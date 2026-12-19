"""Login codes by SMS. The same code in every environment; APP_ENV and SMS_PROVIDER
decide, enforced here: a real SMS only in production with SMS_PROVIDER=startmessaging
(anything else there fails closed: no mock, no test code); dev and staging never send
one, the fallback included, whatever SMS_PROVIDER says.

- `startmessaging` (production): StartMessaging's OTP API, header X-API-Key. The
  server makes a 6-digit code (`secrets`), POST /otp/send delivers it and returns an
  otpRequestId; POST /otp/verify checks what the user typed. Only `verified: true`
  logs anyone in. If StartMessaging can't send (down, refused, no key) and
  MessageCentral is set up, MessageCentral VerifyNow sends instead (it makes and
  checks its own code). A rate limit from StartMessaging is not a failure: no fallback.
- `mock` (dev, staging, tests; with DEBUG on): no SMS. The code's hash is kept and the
  code goes to the server log; MASTER_OTP also passes.
- The review number (REVIEW_LOGIN_PHONE, store review / owner abroad) never gets an
  SMS: only REVIEW_LOGIN_CODE logs it in, and only that number. Blanking the two env
  vars turns it off at once (a code already asked for stops working too).

Our side of each challenge — mobile, provider id, expiry, tries, the asker's IP — is a
row in `otp_challenges`, so a restart or a second process loses nothing. Limits: 3
codes per number per 5 minutes, 20 per IP per 10 minutes, 3 tries per code, and a
number with 6 wrong tries since its last login is locked for 30 minutes. Outside mock
mode the code is never kept or logged.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from .config import settings
from .errors import AppError
from .models import OtpChallenge

log = logging.getLogger("cashbook.otp")

BASE_URL = "https://api.startmessaging.com"
MC_URL = "https://cpaas.messagecentral.com"
TTL_SECONDS = 600  # 10 minutes at most; the provider's own expiry wins if it's shorter
MAX_ATTEMPTS = 3  # then the code is dead: ask for a new one
MAX_PER_MOBILE, WINDOW = 3, timedelta(minutes=5)  # StartMessaging's limit per number
# ponytail: per-IP count in the DB; mobile networks share IPs (CGNAT), raise it if real users hit it.
MAX_PER_IP, IP_WINDOW = 20, timedelta(minutes=10)
LOCK_AFTER, LOCK_WINDOW = 6, timedelta(minutes=30)  # wrong tries since the number's last login
TIMEOUT = 10.0
MOCK = ("mock", "dev")  # "dev": rows written before SMS_PROVIDER existed
_DEAD = re.compile(r"expir|exceed|already|consumed|not.?found|invalid.?request", re.I)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _new_code() -> str:  # tests replace it
    return f"{secrets.randbelow(1_000_000):06d}"


def _hash(challenge_id: str, code: str) -> str:
    return hmac.new(settings.jwt_secret.encode(), f"{challenge_id}:{code}".encode(), hashlib.sha256).hexdigest()


def _same(expected: str, code: str) -> bool:
    return bool(expected) and hmac.compare_digest(expected.encode(), code.encode())


def cannot_send() -> AppError:
    return AppError(503, "otp_send_failed", "Could not send the code — try again.")


def cannot_check() -> AppError:
    return AppError(503, "otp_check_failed", "Could not check the code — try again.")


def too_many() -> AppError:
    return AppError(429, "otp_too_many", "Too many codes for this number. Try again in 5 minutes.")


def too_many_ip() -> AppError:
    return AppError(429, "otp_too_many_ip", "Too many codes asked from this network. Try again in 10 minutes.")


def locked() -> AppError:
    return AppError(429, "otp_locked", "Too many wrong codes. Try again in 30 minutes.")


def _is_review(mobile: str) -> bool:
    return bool(settings.review_login_phone) and mobile == settings.review_login_phone


def _live() -> bool:
    return settings.app_env == "production"


def _mock_ok() -> bool:
    """Mock codes and the staging test code: never in production."""
    return not _live() and settings.sms_provider == "mock" and settings.debug


if not _live() and (settings.startmessaging_api_key or settings.messagecentral_key):
    log.error("An SMS provider key is set on this %s server: remove it. Only production holds it; "
              "it is never used here.", settings.app_env)


def _locked(db: Session, mobile: str, now: datetime) -> bool:
    """6 wrong tries on this number in the last 30 minutes, none counted from before a login."""
    rows = db.execute(select(OtpChallenge.attempts, OtpChallenge.used_at).where(
        OtpChallenge.mobile == mobile, OtpChallenge.created_at >= (now - LOCK_WINDOW).isoformat(),
    ).order_by(OtpChallenge.created_at)).all()
    wrong = 0
    for attempts, used_at in rows:
        wrong = 0 if used_at else wrong + attempts
    return wrong >= LOCK_AFTER


# --- StartMessaging ---------------------------------------------------------

def _post(path: str, body: dict) -> httpx.Response:
    return httpx.post(f"{BASE_URL}{path}", json=body, timeout=TIMEOUT,
                      headers={"X-API-Key": settings.startmessaging_api_key})


def _field(r: httpx.Response, name: str):
    """`name` from the reply, at the top or inside its `data` envelope."""
    try:
        body = r.json()
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    data = body.get("data")
    return data.get(name) if isinstance(data, dict) and name in data else body.get(name)


def _why(r: httpx.Response, code: str) -> str:
    """What the provider said, for our log — with the code blanked out."""
    text = f"HTTP {r.status_code} {r.text[:300]}"
    return text.replace(code, "******") if code else text


def _sm_send(mobile: str, code: str) -> str:
    """StartMessaging's otpRequestId; raises too_many() or cannot_send()."""
    if not settings.startmessaging_api_key:
        log.error("Login code not sent by StartMessaging: STARTMESSAGING_API_KEY is not set on the server")
        raise cannot_send()
    body = {"phoneNumber": f"+91{mobile}", "variables": {"otp": code}, "idempotencyKey": str(uuid.uuid4())}
    if settings.startmessaging_template_id:
        body["templateId"] = settings.startmessaging_template_id
    try:
        r = _post("/otp/send", body)
    except httpx.HTTPError as exc:
        log.error("StartMessaging /otp/send failed: %s", type(exc).__name__)
        raise cannot_send() from exc
    if r.status_code == 429:
        raise too_many()
    request_id = _field(r, "otpRequestId")
    if not r.is_success or not request_id:
        # A wrong key, an empty wallet, their outage: loud in our log, clear to the user.
        log.error("StartMessaging /otp/send refused: %s", _why(r, code))
        raise cannot_send()
    return str(request_id)[:80]


def _sm_check(row: OtpChallenge, code: str) -> str:
    """ok | wrong | dead (expired, used, or out of tries at StartMessaging)."""
    try:
        r = _post("/otp/verify", {"requestId": row.request_id, "otpCode": code})
    except httpx.HTTPError as exc:
        log.error("StartMessaging /otp/verify failed: %s", type(exc).__name__)
        raise cannot_check() from exc
    if r.is_success and _field(r, "verified") is True:
        return "ok"
    if r.status_code in (401, 403, 404) or r.status_code >= 500:  # our key, or their outage: not the user's code
        log.error("StartMessaging /otp/verify refused: %s", _why(r, code))
        raise cannot_check()
    if r.status_code == 429 or _field(r, "attemptsRemaining") == 0 or _DEAD.search(r.text):
        return "dead"
    return "wrong"


# --- MessageCentral VerifyNow (the fallback) ----------------------------------
# From its v3 API pages (cpaas.messagecentral.com): GET a token, POST /verification/v3/send,
# GET /verification/v3/validateOtp. Not yet tried against a live account: the live test covers it.

def _mc_ready() -> bool:
    return bool(settings.messagecentral_customer_id and settings.messagecentral_key)


def _mc(method: str, path: str, params: dict, token: str | None = None) -> httpx.Response:
    # Validate carries the code in the URL: never log the URL, or an exception's text.
    return httpx.request(method, f"{MC_URL}{path}", params=params, timeout=TIMEOUT,
                         headers={"authToken": token} if token else {"accept": "*/*"})


def _mc_token() -> str:
    key = base64.b64encode(settings.messagecentral_key.encode()).decode()
    r = _mc("GET", "/auth/v1/authentication/token", {
        "customerId": settings.messagecentral_customer_id, "key": key, "scope": "NEW", "country": "91"})
    token = _field(r, "token") or _field(r, "authToken")
    if not r.is_success or not token:
        log.error("MessageCentral token refused: HTTP %s %s", r.status_code, r.text[:200].replace(key, "***"))
        raise httpx.HTTPError("no token")
    return str(token)


def _mc_codes(r: httpx.Response) -> set[str]:
    """Its responseCode(s): at the top and inside `data`."""
    try:
        body = r.json()
    except ValueError:
        return set()
    if not isinstance(body, dict):
        return set()
    data = body.get("data") if isinstance(body.get("data"), dict) else {}
    return {str(c) for c in (body.get("responseCode"), data.get("responseCode")) if c is not None}


def _mc_send(mobile: str) -> str:
    """MessageCentral's verificationId; raises cannot_send()."""
    try:
        r = _mc("POST", "/verification/v3/send", {
            "countryCode": "91", "customerId": settings.messagecentral_customer_id, "flowType": "SMS",
            "mobileNumber": mobile, "otpLength": 6}, _mc_token())
    except httpx.HTTPError as exc:
        log.error("MessageCentral send failed: %s", type(exc).__name__)
        raise cannot_send() from exc
    verification_id = _field(r, "verificationId")
    if not r.is_success or not verification_id:
        log.error("MessageCentral send refused: %s", _why(r, ""))
        raise cannot_send()
    # VerifyNow codes default to a 60s life (console can raise it to 300s);
    # log the window it actually gave us, never the code.
    log.info("MessageCentral OTP sent, code valid for %ss", _field(r, "timeout") or "unknown")
    return str(verification_id)[:80]


def _mc_check(row: OtpChallenge, code: str) -> str:
    """ok | wrong | dead, from MessageCentral's validateOtp."""
    try:
        r = _mc("GET", "/verification/v3/validateOtp", {"verificationId": row.request_id, "code": code},
                _mc_token())
    except httpx.HTTPError as exc:
        log.error("MessageCentral validate failed: %s", type(exc).__name__)
        raise cannot_check() from exc
    codes = _mc_codes(r)
    if r.is_success and _field(r, "verificationStatus") == "VERIFICATION_COMPLETED":
        return "ok"
    if "702" in codes:  # WRONG_OTP_PROVIDED
        return "wrong"
    if codes & {"703", "705", "800", "505"}:  # already verified, expired, limit reached, unknown id
        return "dead"
    log.error("MessageCentral validate refused: %s", _why(r, code))
    raise cannot_check()


# --- The two steps -----------------------------------------------------------

def request(db: Session, mobile: str, ip: str | None = None) -> OtpChallenge:
    """Send a code to `mobile` (10 digits) and keep the challenge."""
    now = _now()
    db.execute(delete(OtpChallenge).where(OtpChallenge.created_at < (now - timedelta(days=1)).isoformat()))
    if _locked(db, mobile, now):
        raise locked()
    recent = db.scalar(select(func.count()).select_from(OtpChallenge).where(
        OtpChallenge.mobile == mobile, OtpChallenge.created_at >= (now - WINDOW).isoformat()))
    if recent >= MAX_PER_MOBILE:
        raise too_many()  # before the provider: a tap storm costs nothing
    if ip and db.scalar(select(func.count()).select_from(OtpChallenge).where(
            OtpChallenge.ip == ip[:64], OtpChallenge.created_at >= (now - IP_WINDOW).isoformat())) >= MAX_PER_IP:
        log.warning("Login codes refused: %s from one IP in %s", MAX_PER_IP, IP_WINDOW)
        raise too_many_ip()
    row = OtpChallenge(id=f"otp-{uuid.uuid4().hex}", mobile=mobile, ip=ip[:64] if ip else None,
                       expires_at=(now + timedelta(seconds=TTL_SECONDS)).isoformat(), created_at=now.isoformat())
    if _is_review(mobile):
        row.provider = "review"  # no SMS: REVIEW_LOGIN_CODE is the code
        log.warning("Review number asked for a login code (no SMS sent)")
    elif _mock_ok():
        code = _new_code()
        row.provider, row.code_hash = "mock", _hash(row.id, code)
        log.warning("Mock login code for %s: %s (SMS_PROVIDER=mock, no SMS sent)", mobile, code)
    elif not _live() or settings.sms_provider not in ("startmessaging", "messagecentral"):
        # Fail closed: real SMS only in production; mock only outside it, with DEBUG on.
        log.error("Login code not sent: APP_ENV=%s with SMS_PROVIDER=%s (DEBUG=%s) sends nothing.",
                  settings.app_env, settings.sms_provider, settings.debug)
        raise cannot_send()
    elif settings.sms_provider == "messagecentral":
        if not _mc_ready():
            log.error("SMS_PROVIDER=messagecentral but MessageCentral keys are missing")
            raise cannot_send()
        row.provider, row.request_id = "messagecentral", _mc_send(mobile)
    else:
        code = _new_code()
        try:
            # We generate the code, so we verify it ourselves from its hash.
            # StartMessaging only delivers: its /otp/verify 404'd in production.
            row.provider, row.request_id = "startmessaging", _sm_send(mobile, code)
            row.code_hash = _hash(row.id, code)
        except AppError as err:
            if err.code != "otp_send_failed" or not _mc_ready():
                raise
            row.provider, row.request_id = "messagecentral", _mc_send(mobile)
            log.warning("Login code sent by the fallback, MessageCentral: StartMessaging couldn't send")
    db.add(row)
    db.commit()
    return row


def verify(db: Session, challenge_id: str, mobile: str, code: str) -> None:
    """Raise unless `code` is right for this challenge; then it's used up."""
    row = db.get(OtpChallenge, challenge_id)
    dead = AppError(400, "otp_expired", "This code has expired or was already used. Ask for a new code.")
    if (row is None or row.mobile != mobile or row.used_at or row.attempts >= MAX_ATTEMPTS
            or row.expires_at <= _now().isoformat()):
        raise dead
    if _locked(db, mobile, _now()):
        raise locked()
    row.attempts += 1
    db.commit()  # the try counts even if the check below fails
    if row.provider == "review":
        result = "ok" if _is_review(mobile) and _same(settings.review_login_code, code) else "wrong"
        log.warning("Review number login: %s", "logged in" if result == "ok" else "wrong code")
    elif row.provider in MOCK:
        # Mock codes and staging's test code: only in mock mode outside production, for a code just asked for.
        mine = _same(settings.master_otp, code) or _same(row.code_hash or "", _hash(row.id, code))
        result = "ok" if _mock_ok() and mine else "wrong"
    elif row.provider == "messagecentral":
        result = _mc_check(row, code)
    elif row.code_hash:
        result = "ok" if _same(row.code_hash, _hash(row.id, code)) else "wrong"
    else:
        result = _sm_check(row, code)
    if result == "dead":
        row.attempts = MAX_ATTEMPTS
        db.commit()
        raise dead
    if result == "wrong":
        left = MAX_ATTEMPTS - row.attempts
        if left <= 0:
            raise dead
        raise AppError(400, "otp_wrong", f"Wrong code. {left} tries left.", left=left)
    row.used_at = _now().isoformat()
    db.commit()
