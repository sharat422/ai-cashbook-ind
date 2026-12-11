"""Login codes by SMS (prompt 1).

StartMessaging's OTP API (https://startmessaging.com/otp-api), header X-API-Key:
the server makes a 6-digit code (`secrets`), POST /otp/send delivers it on their
non-DLT route and returns an otpRequestId; POST /otp/verify checks what the user
typed against that id. Only `verified: true` from StartMessaging logs anyone in.
The code itself is never kept or logged. Our side of each challenge — mobile,
requestId, expiry, tries — is a row in `otp_challenges`, so a server restart or a
second process loses nothing.

Staging's test code: with DEBUG on and MASTER_OTP set, that code also passes
for a code just asked for (same tries, same expiry); with DEBUG off it's ignored.
With DEBUG on and no StartMessaging key (local dev, tests), a dev sender keeps
only a hash of the code and writes the code to the server log — never to the app. Without DEBUG, no key means no codes: the request
fails with "Could not send the code — try again".
"""
from __future__ import annotations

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
TTL_SECONDS = 600  # 10 minutes at most; StartMessaging's own expiry wins if it's shorter
MAX_ATTEMPTS = 3  # then the code is dead: ask for a new one
MAX_PER_MOBILE, WINDOW = 3, timedelta(minutes=5)  # StartMessaging's limit per number
TIMEOUT = 10.0
_DEAD = re.compile(r"expir|exceed|already|consumed|not.?found|invalid.?request", re.I)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _new_code() -> str:  # tests replace it
    return f"{secrets.randbelow(1_000_000):06d}"


def _hash(challenge_id: str, code: str) -> str:
    return hmac.new(settings.jwt_secret.encode(), f"{challenge_id}:{code}".encode(), hashlib.sha256).hexdigest()


def cannot_send() -> AppError:
    return AppError(503, "otp_send_failed", "Could not send the code — try again.")


def cannot_check() -> AppError:
    return AppError(503, "otp_check_failed", "Could not check the code — try again.")


def too_many() -> AppError:
    return AppError(429, "otp_too_many", "Too many codes for this number. Try again in 5 minutes.")


def _provider() -> str:
    if settings.startmessaging_api_key:
        return "startmessaging"
    if settings.debug:
        return "dev"
    log.error("Login code not sent: STARTMESSAGING_API_KEY is not set on the server")
    raise cannot_send()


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
    """What StartMessaging said, for our log — with the code blanked out."""
    return f"HTTP {r.status_code} {r.text[:300]}".replace(code, "******")


def request(db: Session, mobile: str) -> OtpChallenge:
    """Send a code to `mobile` (10 digits) and keep the challenge."""
    now = _now()
    db.execute(delete(OtpChallenge).where(OtpChallenge.created_at < (now - timedelta(days=1)).isoformat()))
    recent = db.scalar(select(func.count()).select_from(OtpChallenge).where(
        OtpChallenge.mobile == mobile, OtpChallenge.created_at >= (now - WINDOW).isoformat()))
    if recent >= MAX_PER_MOBILE:
        raise too_many()  # before the provider: a tap storm costs nothing
    row = OtpChallenge(id=f"otp-{uuid.uuid4().hex}", mobile=mobile, provider=_provider(),
                       expires_at=(now + timedelta(seconds=TTL_SECONDS)).isoformat(), created_at=now.isoformat())
    code = _new_code()
    if row.provider == "dev":
        row.code_hash = _hash(row.id, code)
        log.warning("DEBUG login code for %s: %s (dev sender: no STARTMESSAGING_API_KEY)", mobile, code)
    else:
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
        row.request_id = str(request_id)[:80]
    db.add(row)
    db.commit()
    return row


def _check_with_provider(row: OtpChallenge, code: str) -> str:
    """ok | wrong | dead (expired, used, or out of tries at StartMessaging)."""
    try:
        r = _post("/otp/verify", {"requestId": row.request_id, "otpCode": code})
    except httpx.HTTPError as exc:
        log.error("StartMessaging /otp/verify failed: %s", type(exc).__name__)
        raise cannot_check() from exc
    if r.is_success and _field(r, "verified") is True:
        return "ok"
    if r.status_code in (401, 403) or r.status_code >= 500:  # our key, or their outage: not the user's code
        log.error("StartMessaging /otp/verify refused: %s", _why(r, code))
        raise cannot_check()
    if r.status_code == 429 or _field(r, "attemptsRemaining") == 0 or _DEAD.search(r.text):
        return "dead"
    return "wrong"


def verify(db: Session, challenge_id: str, mobile: str, code: str) -> None:
    """Raise unless `code` is right for this challenge; then it's used up."""
    row = db.get(OtpChallenge, challenge_id)
    dead = AppError(400, "otp_expired", "This code has expired or was already used. Ask for a new code.")
    if (row is None or row.mobile != mobile or row.used_at or row.attempts >= MAX_ATTEMPTS
            or row.expires_at <= _now().isoformat()):
        raise dead
    row.attempts += 1
    db.commit()  # the try counts even if the check below fails
    if settings.debug and settings.master_otp and hmac.compare_digest(code.encode(), settings.master_otp.encode()):
        result = "ok"  # staging's test code; never reaches StartMessaging
    elif row.provider == "dev":
        result = "ok" if hmac.compare_digest(row.code_hash or "", _hash(row.id, code)) else "wrong"
    else:
        result = _check_with_provider(row, code)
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
