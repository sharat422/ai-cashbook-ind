"""Prompt 2: one OTP login per India calendar day. The OTP verify stores the
India date on the user; every authenticated call after midnight IST is a 401
`daily_login_required` until the next OTP, even though the 30-day token hasn't
expired. A server restart changes nothing (the date is in the database)."""

from datetime import date, timedelta

from app import calc, security
from app.database import SessionLocal
from app.models import User
from app.routers import auth as auth_mod
from conftest import TEST_OTP, _login, _unique_mobile

API = "/api/v1"


def _tomorrow() -> str:
    return (date.fromisoformat(calc.today_iso()) + timedelta(days=1)).isoformat()


def _stored(mobile):
    with SessionLocal() as db:  # a fresh session: what a restarted server would read
        return db.query(User).filter_by(mobile=mobile).one().last_otp_verified_date


def test_same_day_works_next_day_asks_for_an_otp(client, monkeypatch):
    mobile = _unique_mobile()
    headers = _login(client, mobile)
    assert _stored(mobile) == calc.today_iso()
    for _ in range(3):
        assert client.get(f"{API}/me/businesses", headers=headers).status_code == 200

    # Past midnight India time: the same unexpired token is refused, with its own code.
    tomorrow = _tomorrow()
    monkeypatch.setattr(security, "today_iso", lambda: tomorrow)
    r = client.get(f"{API}/me/businesses", headers=headers)
    assert (r.status_code, r.json()["code"]) == (401, "daily_login_required")

    # A fresh OTP that day: in again, and the day is moved on.
    monkeypatch.setattr(auth_mod, "today_iso", lambda: tomorrow)
    headers = _login(client, mobile)
    assert _stored(mobile) == tomorrow
    assert client.get(f"{API}/me/businesses", headers=headers).status_code == 200


def test_a_wrong_or_unverified_otp_does_not_move_the_date(client):
    mobile = _unique_mobile()
    headers = _login(client, mobile)
    with SessionLocal() as db:
        db.query(User).filter_by(mobile=mobile).one().last_otp_verified_date = "2026-01-01"
        db.commit()
    vid = client.post(f"{API}/auth/otp/request", json={"mobile": mobile}).json()["verificationId"]
    r = client.post(f"{API}/auth/otp/verify", json={"verificationId": vid, "mobile": mobile, "otp": "000000"})
    assert r.status_code == 400
    assert _stored(mobile) == "2026-01-01"  # a code asked for but never verified doesn't count
    assert client.get(f"{API}/me/businesses", headers=headers).json()["code"] == "daily_login_required"
    r = client.post(f"{API}/auth/otp/verify", json={"verificationId": vid, "mobile": mobile, "otp": TEST_OTP})
    assert r.status_code == 200 and _stored(mobile) == calc.today_iso()


def test_a_user_from_before_this_change_logs_in_once(client):
    mobile = _unique_mobile()
    headers = _login(client, mobile)
    with SessionLocal() as db:
        db.query(User).filter_by(mobile=mobile).one().last_otp_verified_date = None
        db.commit()
    assert client.get(f"{API}/me/businesses", headers=headers).json()["code"] == "daily_login_required"
