"""SMS OTP across environments: SMS_PROVIDER picks the sender (mock on staging, never in
production), the staging test code works only in mock mode, a number is locked after
repeated wrong codes, an IP can't ask for codes without end, the one review number
logs in with its fixed code (and that code works for no other number), MessageCentral
sends only when StartMessaging can't, and a restart loses no pending code or session."""

import base64
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from app import otp
from app.config import Settings, settings
from app.database import SessionLocal, engine
from app.main import app
from app.models import OtpChallenge
from conftest import TEST_OTP
from test_otp_sms import _ask, _verify, sms  # noqa: F401  (sms: the faked StartMessaging)

API = "/api/v1"
REVIEW, REVIEW_CODE = "6000000099", "314159"  # fictional


def _ask_from(client, mobile, ip):
    return client.post(f"{API}/auth/otp/request", json={"mobile": mobile}, headers={"X-Forwarded-For": ip})


def _provider_of(vid):
    with SessionLocal() as db:
        return db.get(OtpChallenge, vid).provider


class MessageCentral:
    """MessageCentral VerifyNow v3 as its API pages describe it, faked at httpx.request."""

    def __init__(self):
        self.calls, self.code, self.fail = [], "771234", None

    def __call__(self, method, url, params, timeout, headers):
        path = url.removeprefix(otp.MC_URL)
        self.calls.append((method, path, params, headers))
        if self.fail and path != "/auth/v1/authentication/token":
            return self.fail
        if path == "/auth/v1/authentication/token":
            return httpx.Response(200, json={"status": 200, "token": "mc-token"})
        if path == "/verification/v3/send":
            return httpx.Response(200, json={"responseCode": 200, "message": "SUCCESS", "data": {
                "verificationId": "2949", "mobileNumber": params["mobileNumber"], "responseCode": "200",
                "errorMessage": None, "timeout": "60", "transactionId": "t1"}})
        if params["code"] == self.code:
            return httpx.Response(200, json={"responseCode": 200, "message": "SUCCESS", "data": {
                "verificationId": "2949", "responseCode": "200", "verificationStatus": "VERIFICATION_COMPLETED"}})
        return httpx.Response(400, json={"responseCode": 702, "message": "WRONG_OTP_PROVIDED", "data": None})


@pytest.fixture
def mc(monkeypatch):
    monkeypatch.setattr(settings, "messagecentral_customer_id", "C-TEST")
    monkeypatch.setattr(settings, "messagecentral_key", "mc-key")
    fake = MessageCentral()
    monkeypatch.setattr(otp.httpx, "request", fake)
    return fake


def test_app_env_sets_the_sender_and_bad_values_refuse_to_start():
    prod = {"debug": False, "jwt_secret": "x" * 40, "app_encryption_key": "k"}
    assert Settings(app_env="production", sms_provider="", **prod).sms_provider == "startmessaging"
    assert Settings(app_env="staging", sms_provider="").sms_provider == "mock"
    assert Settings(app_env="dev", sms_provider="").sms_provider == "mock"
    for bad in ({"app_env": "prod"}, {"sms_provider": "twilio"}, {"sms_provider": "msg91"},
                {"review_login_phone": "6000000099"},  # without its code
                {"review_login_phone": "12345", "review_login_code": "314159"},
                {"review_login_phone": "6000000099", "review_login_code": "12"}):
        with pytest.raises(ValueError):
            Settings(**{"app_env": "staging", "sms_provider": "mock", **bad})


def test_production_with_sms_provider_mock_fails_closed_no_login(client, monkeypatch, caplog):
    """A production server set to mock by mistake: no code, no mock code, no test code."""
    monkeypatch.setattr(settings, "master_otp", "123456")
    pending = _ask(client, "9876540018").json()["verificationId"]  # asked while still dev (mock)
    monkeypatch.setattr(settings, "app_env", "production")  # SMS_PROVIDER stays mock, DEBUG even on
    caplog.set_level(logging.INFO, logger="cashbook.otp")
    caplog.clear()  # from here on: the production server's log
    r = _ask(client, "9876540019")
    assert (r.status_code, r.json()["code"]) == (503, "otp_send_failed")
    assert "APP_ENV=production with SMS_PROVIDER=mock" in caplog.text and TEST_OTP not in caplog.text
    with SessionLocal() as db:
        assert db.query(OtpChallenge).filter_by(mobile="9876540019").count() == 0
    assert _verify(client, pending, "9876540018", "123456").json()["code"] == "otp_wrong"  # no test code
    assert _verify(client, pending, "9876540018", TEST_OTP).json()["code"] == "otp_wrong"  # no mock code


def test_staging_never_sends_a_real_sms_even_set_to_startmessaging_with_a_key(client, monkeypatch, mc):
    monkeypatch.setattr(settings, "app_env", "staging")
    monkeypatch.setattr(settings, "sms_provider", "startmessaging")
    monkeypatch.setattr(settings, "startmessaging_api_key", "sm_live_test")
    calls = []
    monkeypatch.setattr(otp.httpx, "post", lambda *a, **k: calls.append(a))
    r = _ask(client, "9876540020")
    assert (r.status_code, r.json()["code"]) == (503, "otp_send_failed")
    assert calls == [] and mc.calls == []  # neither StartMessaging nor the fallback


def test_mock_mode_sends_no_sms_the_code_is_only_in_the_staging_log(client, monkeypatch, caplog):
    def no_network(*a, **k):
        raise AssertionError("mock mode must not call an SMS provider")
    monkeypatch.setattr(otp.httpx, "post", no_network)
    monkeypatch.setattr(otp.httpx, "request", no_network)
    caplog.set_level(logging.INFO, logger="cashbook.otp")
    r = _ask(client, "9876540001")
    assert r.status_code == 200 and set(r.json()) == {"verificationId", "mobile"}
    assert _provider_of(r.json()["verificationId"]) == "mock"
    assert f"Mock login code for 9876540001: {TEST_OTP}" in caplog.text  # staging's log, never the app
    assert _verify(client, r.json()["verificationId"], "9876540001", "000000").json()["code"] == "otp_wrong"
    assert _verify(client, r.json()["verificationId"], "9876540001", TEST_OTP).json()["token"]


def test_the_staging_test_code_never_works_with_a_real_sms_provider(client, sms, monkeypatch):
    monkeypatch.setattr(settings, "master_otp", "123456")
    monkeypatch.setattr(settings, "debug", True)  # even on staging, once SMS_PROVIDER=startmessaging
    vid = _ask(client, "9876540002").json()["verificationId"]
    assert _verify(client, vid, "9876540002", "123456").json()["code"] == "otp_wrong"
    assert _verify(client, vid, "9876540002", TEST_OTP).json()["token"]  # the real SMS code does


def test_six_wrong_codes_lock_the_number_for_30_minutes(client, sms, monkeypatch):
    m = "9876540003"
    first = _ask(client, m).json()["verificationId"]
    assert [_verify(client, first, m, "000000").json()["code"] for _ in range(3)] == [
        "otp_wrong", "otp_wrong", "otp_expired"]
    second = _ask(client, m).json()["verificationId"]
    assert [_verify(client, second, m, "000000").json()["code"] for _ in range(3)] == [
        "otp_wrong", "otp_wrong", "otp_expired"]
    r = _ask(client, m)
    assert (r.status_code, r.json()["code"], r.json()["detail"]) == (
        429, "otp_locked", "Too many wrong codes. Try again in 30 minutes.")
    sends = len([c for c in sms.calls if c[0] == "/otp/send"])
    assert sends == 2  # no SMS while locked
    later = otp._now() + otp.LOCK_WINDOW
    monkeypatch.setattr(otp, "_now", lambda: later)
    assert _ask(client, m).status_code == 200  # 30 minutes on


def test_a_login_clears_the_wrong_tries_and_a_locked_number_cannot_keep_guessing(client, sms):
    m = "9876540004"
    vid = _ask(client, m).json()["verificationId"]
    [_verify(client, vid, m, "000000") for _ in range(3)]
    vid = _ask(client, m).json()["verificationId"]
    [_verify(client, vid, m, "000000") for _ in range(2)]
    assert _verify(client, vid, m, TEST_OTP).json()["token"]  # 5 wrong, then right: logged in
    vid = _ask(client, m).json()["verificationId"]
    assert _verify(client, vid, m, "000000").json()["code"] == "otp_wrong"  # counting starts again
    # A number locked with a live code can't keep guessing on it.
    n = "9876540005"
    a = _ask(client, n).json()["verificationId"]
    b = _ask(client, n).json()["verificationId"]
    [_verify(client, a, n, "000000") for _ in range(3)]
    [_verify(client, b, n, "000000") for _ in range(2)]
    c = _ask(client, n).json()["verificationId"]
    assert _verify(client, b, n, "000000").json()["code"] == "otp_expired"  # the 6th wrong try
    assert _verify(client, c, n, TEST_OTP).json()["code"] == "otp_locked"  # even the right code, for now


def test_one_ip_can_ask_for_20_codes_in_10_minutes(client, sms, monkeypatch):
    monkeypatch.setattr(otp, "MAX_PER_IP", 2)
    assert _ask_from(client, "9876540006", "203.0.113.7").status_code == 200
    assert _ask_from(client, "9876540007", "203.0.113.7").status_code == 200
    r = _ask_from(client, "9876540008", "203.0.113.7")
    assert (r.status_code, r.json()["code"]) == (429, "otp_too_many_ip")
    assert len(sms.calls) == 2  # the third never reaches StartMessaging
    assert _ask_from(client, "9876540008", "203.0.113.8").status_code == 200  # another network
    later = otp._now() + otp.IP_WINDOW
    monkeypatch.setattr(otp, "_now", lambda: later)
    assert _ask_from(client, "9876540009", "203.0.113.7").status_code == 200


def test_the_review_number_logs_in_with_its_fixed_code_from_anywhere_and_no_other_number_does(
        client, sms, monkeypatch, caplog):
    monkeypatch.setattr(settings, "review_login_phone", REVIEW)
    monkeypatch.setattr(settings, "review_login_code", REVIEW_CODE)
    caplog.set_level(logging.INFO, logger="cashbook.otp")
    usa = "198.51.100.20"  # outside India: no SMS needed
    vid = _ask_from(client, REVIEW, usa).json()["verificationId"]
    assert sms.calls == []  # no SMS to the review number, no cost
    assert _verify(client, vid, REVIEW, "000000").json()["code"] == "otp_wrong"
    r = _verify(client, vid, REVIEW, REVIEW_CODE)
    assert r.status_code == 200 and r.json()["user"]["mobile"] == REVIEW
    assert "Review number login: wrong code" in caplog.text and "Review number login: logged in" in caplog.text
    assert REVIEW_CODE not in caplog.text
    # The fixed code is no master code: any other number needs its own SMS code.
    other = _ask(client, "9876540010").json()["verificationId"]
    assert _verify(client, other, "9876540010", REVIEW_CODE).json()["code"] == "otp_wrong"
    assert _verify(client, vid, "9876540010", REVIEW_CODE).json()["code"] == "otp_expired"  # its challenge, too
    # Rate-limited like any number.
    pending = _ask_from(client, REVIEW, usa).json()["verificationId"]
    assert _ask_from(client, REVIEW, usa).status_code == 200
    assert _ask_from(client, REVIEW, usa).json()["code"] == "otp_too_many"
    # Turned off by env alone (both blank): at once, even for a code already asked for.
    monkeypatch.setattr(settings, "review_login_phone", "")
    monkeypatch.setattr(settings, "review_login_code", "")
    assert _verify(client, pending, REVIEW, REVIEW_CODE).json()["code"] == "otp_wrong"


def test_on_staging_the_test_code_does_not_open_the_review_number(client, monkeypatch):
    monkeypatch.setattr(settings, "review_login_phone", REVIEW[:-1] + "8")
    monkeypatch.setattr(settings, "review_login_code", REVIEW_CODE)
    monkeypatch.setattr(settings, "master_otp", "123456")
    vid = _ask(client, REVIEW[:-1] + "8").json()["verificationId"]
    assert _verify(client, vid, REVIEW[:-1] + "8", "123456").json()["code"] == "otp_wrong"
    assert _verify(client, vid, REVIEW[:-1] + "8", TEST_OTP).json()["code"] == "otp_wrong"
    assert _verify(client, vid, REVIEW[:-1] + "8", REVIEW_CODE).json()["token"]  # only its fixed code


def test_messagecentral_sends_only_when_startmessaging_cannot(client, sms, mc, caplog):
    caplog.set_level(logging.INFO, logger="cashbook.otp")
    # StartMessaging fine: MessageCentral never called.
    assert _ask(client, "9876540011").status_code == 200 and mc.calls == []
    # StartMessaging rate-limits this number: that's no failure, no fallback.
    sms.fail = httpx.Response(429, json={"success": False, "message": "Too many requests"})
    assert _ask(client, "9876540012").json()["code"] == "otp_too_many" and mc.calls == []
    # StartMessaging down: MessageCentral sends (its own 6-digit code).
    sms.fail = httpx.Response(502, text="Bad gateway")
    r = _ask(client, "9876540013")
    assert r.status_code == 200, r.text
    vid = r.json()["verificationId"]
    assert _provider_of(vid) == "messagecentral"
    (m1, token_path, token_params, _), (m2, send_path, send_params, send_headers) = mc.calls[:2]
    assert (m1, token_path, m2, send_path) == ("GET", "/auth/v1/authentication/token", "POST", "/verification/v3/send")
    assert token_params == {"customerId": "C-TEST", "key": base64.b64encode(b"mc-key").decode(),
                            "scope": "NEW", "country": "91"}
    assert send_params == {"countryCode": "91", "customerId": "C-TEST", "flowType": "SMS",
                           "mobileNumber": "9876540013", "otpLength": 6}
    assert send_headers == {"authToken": "mc-token"}
    # Its code is checked by MessageCentral, not StartMessaging.
    checks_before = len(sms.calls)
    assert _verify(client, vid, "9876540013", TEST_OTP).json()["code"] == "otp_wrong"  # 702
    r = _verify(client, vid, "9876540013", mc.code)
    assert r.status_code == 200 and r.json()["token"]
    assert len(sms.calls) == checks_before
    assert mc.calls[-1][1:3] == ("/verification/v3/validateOtp", {"verificationId": "2949", "code": mc.code})
    assert mc.code not in caplog.text and TEST_OTP not in caplog.text


def test_both_providers_down_is_a_clear_error_and_expired_codes_are_dead(client, sms, mc):
    sms.fail = httpx.Response(502, text="Bad gateway")
    mc.fail = httpx.Response(500, json={"responseCode": 500, "message": "SERVER_ERROR"})
    r = _ask(client, "9876540014")
    assert (r.status_code, r.json()["code"]) == (503, "otp_send_failed")
    mc.fail = None
    vid = _ask(client, "9876540015").json()["verificationId"]
    mc.fail = httpx.Response(400, json={"responseCode": 705, "message": "VERIFICATION_EXPIRED", "data": None})
    assert _verify(client, vid, "9876540015", mc.code).json()["code"] == "otp_expired"
    mc.fail = None
    vid = _ask(client, "9876540016").json()["verificationId"]
    mc.fail = httpx.Response(401, json={"responseCode": 401, "message": "UNAUTHORIZED"})  # its key refused
    assert _verify(client, vid, "9876540016", mc.code).json()["code"] == "otp_check_failed"


def test_a_restart_keeps_the_pending_code_and_the_session(client, make_user):
    owner = make_user()
    pending = _ask(client, "9876540017").json()["verificationId"]
    engine.dispose()  # every database connection gone, as after a restart
    with TestClient(app) as fresh:
        assert fresh.get(f"{API}/me/businesses", headers=owner.headers).status_code == 200  # still logged in
        r = fresh.post(f"{API}/auth/otp/verify", json={"verificationId": pending, "mobile": "9876540017",
                                                     "otp": TEST_OTP})
        assert r.status_code == 200 and r.json()["token"]
    assert not hasattr(otp, "_STORE") and not hasattr(otp, "_codes")  # nothing kept in memory
