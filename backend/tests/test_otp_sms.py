"""Prompt 1: login codes by real SMS through StartMessaging's OTP API. The server
makes the code, StartMessaging sends and checks it, and only its `verified: true`
logs anyone in. The challenge is a database row (a restart loses nothing); the
staging test code (MASTER_OTP) works only with DEBUG on; a provider problem is a clear "Could not send the code — try
again", never a silent failure, a code in the log, or a code shown in the app."""

import logging
import uuid

import httpx
import pytest

from app import otp
from app.config import settings
from app.database import SessionLocal
from app.models import OtpChallenge
from app.routers import auth as auth_mod
from conftest import REAL_NEW_CODE, TEST_OTP

API = "/api/v1"


class Provider:
    """StartMessaging's OTP API as its docs describe it, faked at httpx.post."""

    def __init__(self):
        self.calls, self.sent, self.fail = [], {}, None

    def __call__(self, url, json, timeout, headers):
        self.calls.append((url.removeprefix(otp.BASE_URL), json, headers))
        if self.fail:
            return self.fail(url) if callable(self.fail) else self.fail
        if url.endswith("/otp/send"):
            rid = f"otpreq-{len(self.calls)}"
            self.sent[rid] = json["variables"]["otp"]
            return httpx.Response(201, json={"success": True, "statusCode": 201, "requestId": "req_envelope",
                                             "data": {"otpRequestId": rid, "messageId": "m1", "status": "queued"}})
        return httpx.Response(200, json={"success": True,
                                         "data": {"verified": self.sent.get(json["requestId"]) == json["otpCode"]}})


@pytest.fixture
def sms(monkeypatch):
    monkeypatch.setattr(settings, "app_env", "production")
    monkeypatch.setattr(settings, "sms_provider", "startmessaging")
    monkeypatch.setattr(settings, "startmessaging_api_key", "sm_live_test")
    monkeypatch.setattr(settings, "debug", False)  # production
    monkeypatch.setattr(settings, "rate_limit_enabled", False)  # the per-IP limiter has its own tests
    provider = Provider()
    monkeypatch.setattr(otp.httpx, "post", provider)
    return provider


def _ask(client, mobile):
    return client.post(f"{API}/auth/otp/request", json={"mobile": mobile})


def _verify(client, vid, mobile, code):
    return client.post(f"{API}/auth/otp/verify", json={"verificationId": vid, "mobile": mobile, "otp": code})


def test_the_server_makes_a_random_6_digit_code():
    codes = {REAL_NEW_CODE() for _ in range(50)}
    assert all(len(c) == 6 and c.isdigit() for c in codes) and len(codes) > 40


def test_a_real_sms_code_logs_in_and_123456_does_not(client, sms, monkeypatch):
    monkeypatch.setattr(settings, "master_otp", "123456")  # left set by mistake: production ignores it
    r = _ask(client, "9876543210")
    assert r.status_code == 200, r.text
    vid = r.json()["verificationId"]
    assert set(r.json()) == {"verificationId", "mobile"}  # no code ever goes to the app
    path, body, headers = sms.calls[0]
    assert (path, headers) == ("/otp/send", {"X-API-Key": "sm_live_test"})
    assert body["phoneNumber"] == "+919876543210" and body["variables"] == {"otp": TEST_OTP}
    uuid.UUID(body["idempotencyKey"])
    assert set(body) == {"phoneNumber", "variables", "idempotencyKey"}  # no templateId unless one is set
    # Only the request id is kept, in the database (a restart doesn't lose it); never the code.
    assert not hasattr(auth_mod, "_OTP_STORE")
    with SessionLocal() as db:
        row = db.get(OtpChallenge, vid)
        assert (row.mobile, row.provider, row.request_id, row.code_hash) == ("9876543210", "startmessaging", "otpreq-1", None)

    r = _verify(client, vid, "9876543210", "123456")  # MASTER_OTP with DEBUG off: just a wrong code
    assert (r.status_code, r.json()["code"], r.json()["params"]) == (400, "otp_wrong", {"left": "2"})
    assert sms.calls[1][:2] == ("/otp/verify", {"requestId": "otpreq-1", "otpCode": "123456"})
    r = _verify(client, vid, "9876543210", TEST_OTP)
    assert r.status_code == 200 and r.json()["token"]
    assert _verify(client, vid, "9876543210", TEST_OTP).json()["code"] == "otp_expired"  # one use only
    assert len(sms.calls) == 3  # the used code isn't sent to StartMessaging again


def test_staging_test_code_logs_in_with_debug_on(client, monkeypatch):
    """Staging (DEBUG on, MASTER_OTP=123456): it logs in for a code just asked for, once, like any code."""
    monkeypatch.setattr(settings, "master_otp", "123456")
    vid = _ask(client, "9876543230").json()["verificationId"]
    assert _verify(client, vid, "9876543231", "123456").json()["code"] == "otp_expired"  # another number's code
    r = _verify(client, vid, "9876543230", "123456")
    assert r.status_code == 200 and r.json()["token"]
    assert _verify(client, vid, "9876543230", "123456").json()["code"] == "otp_expired"  # one use
    assert _verify(client, "otp-none", "9876543230", "123456").json()["code"] == "otp_expired"  # no code asked for


def test_three_wrong_tries_kill_the_code(client, sms):
    vid = _ask(client, "9876543215").json()["verificationId"]
    assert [_verify(client, vid, "9876543215", "000000").json()["code"] for _ in range(3)] == [
        "otp_wrong", "otp_wrong", "otp_expired"]
    assert _verify(client, vid, "9876543215", TEST_OTP).json()["code"] == "otp_expired"  # even the right code now
    assert len(sms.calls) == 4  # 1 send + 3 checks; the 4th never reaches StartMessaging


def test_only_verified_true_from_startmessaging_logs_in(client, sms):
    vid = _ask(client, "9876543216").json()["verificationId"]
    sms.fail = httpx.Response(200, json={"success": True, "data": {"verified": "true"}})  # not the boolean
    assert _verify(client, vid, "9876543216", TEST_OTP).json()["code"] == "otp_wrong"
    sms.fail = httpx.Response(400, json={"success": False, "message": "OTP has expired"})
    assert _verify(client, vid, "9876543216", TEST_OTP).json()["code"] == "otp_expired"


def test_sms_unavailable_is_a_clear_error_and_the_code_is_never_logged(client, sms, caplog):
    caplog.set_level(logging.INFO, logger="cashbook.otp")
    for fail in (lambda url: (_ for _ in ()).throw(httpx.ConnectTimeout("slow")),
                 httpx.Response(402, json={"success": False, "message": f"Insufficient balance for otp {TEST_OTP}"}),
                 httpx.Response(401, json={"success": False, "message": "Invalid API key"}),
                 httpx.Response(201, json={"success": True, "data": {}}),  # no otpRequestId
                 httpx.Response(502, text="Bad gateway")):
        sms.fail = fail
        r = _ask(client, "9876543211")
        assert (r.status_code, r.json()["code"], r.json()["detail"]) == (
            503, "otp_send_failed", "Could not send the code — try again.")
    assert "Insufficient balance" in caplog.text and "Invalid API key" in caplog.text
    assert TEST_OTP not in caplog.text
    sms.fail = httpx.Response(429, json={"success": False, "message": "Too many requests"})
    r = _ask(client, "9876543217")
    assert (r.status_code, r.json()["code"]) == (429, "otp_too_many")


def test_checking_the_code_fails_clearly(client, sms):
    vid = _ask(client, "9876543212").json()["verificationId"]
    for fail in (lambda url: (_ for _ in ()).throw(httpx.ReadTimeout("slow")),
                 httpx.Response(401, json={"success": False, "message": "Invalid API key"}),
                 httpx.Response(500, text="oops")):
        sms.fail = fail
        r = _verify(client, vid, "9876543212", TEST_OTP)
        assert (r.status_code, r.json()["code"]) == (503, "otp_check_failed")


def test_three_codes_per_number_per_five_minutes(client, sms, monkeypatch):
    for _ in range(3):
        assert _ask(client, "9876543213").status_code == 200
    r = _ask(client, "9876543213")
    assert (r.status_code, r.json()["code"], r.json()["detail"]) == (
        429, "otp_too_many", "Too many codes for this number. Try again in 5 minutes.")
    assert len(sms.calls) == 3  # the fourth never reaches StartMessaging (no charge, no tap storm)
    assert _ask(client, "9876543299").status_code == 200  # another number isn't held up
    later = otp._now() + otp.WINDOW
    monkeypatch.setattr(otp, "_now", lambda: later)
    assert _ask(client, "9876543213").status_code == 200  # five minutes on, it's allowed again


def test_no_key_without_debug_sends_nothing(client, sms, monkeypatch):
    monkeypatch.setattr(settings, "startmessaging_api_key", "")
    r = _ask(client, "9876543214")
    assert (r.status_code, r.json()["code"]) == (503, "otp_send_failed")
    assert sms.calls == []


def test_a_template_id_is_sent_only_when_set(client, sms, monkeypatch):
    monkeypatch.setattr(settings, "startmessaging_template_id", "tpl_login")
    assert _ask(client, "9876543218").status_code == 200
    assert sms.calls[0][1]["templateId"] == "tpl_login"
