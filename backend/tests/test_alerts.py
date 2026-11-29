"""Owner notifications: push (FCM), WhatsApp and in-app, by the person's
preferences. The daily summary is sent by the server at their hour, with no app
open; a type switched off stops; a failed reminder and a recurring entry recorded
by itself are notified too."""

import json
from datetime import date, datetime, time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app import alerts, push
from app import statement_send as sending
from app.calc import IST, today_iso
from app.config import settings
from helpers import add_income

API = "/api/v1"


@pytest.fixture
def fcm(client, monkeypatch):
    """FCM switched on (a service-account key set), its sends recorded; a clock; the cron secret."""
    monkeypatch.setattr(settings, "fcm_service_account", '{"project_id": "bolcash-test"}')
    monkeypatch.setattr(settings, "cron_secret", "cr0n")
    sent = []
    gone = set()

    def send(tokens, title, body, data=None):
        sent.extend((t, title, body, data) for t in tokens)
        return [t for t in tokens if t in gone]
    monkeypatch.setattr(push, "send", send)
    clock = {"now": datetime.combine(date.fromisoformat(today_iso()), time(20, 30), IST)}
    monkeypatch.setattr(sending, "ist_now", lambda: clock["now"])
    cron = lambda: client.post(f"{API}/cron/daily-summary", headers={"X-Cron-Secret": "cr0n"})  # noqa: E731
    return sent, gone, clock, cron


def _token(client, headers, token="fcm-token-0123456789", platform="android"):
    r = client.post(f"{API}/push/tokens", headers=headers, json={"token": token, "platform": platform})
    assert r.status_code == 200, r.text


def _feed(client, headers):
    r = client.get(f"{API}/notifications/feed", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _prefs(client, headers, **body):
    r = client.put(f"{API}/notifications/preferences", headers=headers, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_the_daily_summary_arrives_as_a_push_with_the_app_closed_once_a_day(make_user, client, fcm):
    sent, _, clock, cron = fcm
    owner = make_user()
    _token(client, owner.headers)
    add_income(client, owner.headers, amount=500, date=today_iso(), client_id="i1")
    assert client.get(f"{API}/notifications/preferences", headers=owner.headers).json()["dailySummaryHour"] == 20

    clock["now"] = clock["now"].replace(hour=19)  # before their hour: nothing
    cron()
    assert sent == []
    clock["now"] = clock["now"].replace(hour=20)
    assert cron().status_code == 200
    [(token, title, body, data)] = [s for s in sent if s[0] == "fcm-token-0123456789"]
    assert title == "🟢 Today: ₹500.00 profit" and "Income: ₹500.00" in body
    assert data["type"] == "daily_summary" and data["businessId"] == owner.business["id"]
    [item] = _feed(client, owner.headers)
    assert (item["type"], item["title"]) == ("daily_summary", title)
    cron()  # later the same day: not again
    assert len([s for s in sent if s[0] == "fcm-token-0123456789"]) == 1


def test_a_type_switched_off_stops_and_one_channel_can_stay(make_user, client, fcm):
    sent, _, _, cron = fcm
    owner = make_user()
    _token(client, owner.headers, "fcm-token-off-000001")
    prefs = _prefs(client, owner.headers, types={"daily_summary": {"push": False, "in_app": False}})
    assert prefs["types"]["daily_summary"] == {"push": False, "whatsapp": False, "in_app": False}
    cron()
    assert not [s for s in sent if s[0] == "fcm-token-off-000001"] and _feed(client, owner.headers) == []

    _prefs(client, owner.headers, types={"daily_summary": {"in_app": True}}, dailySummaryHour=6)
    cron()
    assert not [s for s in sent if s[0] == "fcm-token-off-000001"]  # push still off
    assert [i["type"] for i in _feed(client, owner.headers)] == ["daily_summary"]
    assert client.put(f"{API}/notifications/preferences", headers=owner.headers,
                      json={"types": {"birthday": {"push": True}}}).status_code == 422


def test_a_reminder_that_didnt_go_and_a_recurring_entry_are_notified(make_user, client, fcm, monkeypatch):
    sent, _, clock, _ = fcm
    from app.notifications import WhatsAppSendError
    from conftest import days_ago_iso
    from helpers import add_customer, add_ledger
    owner = make_user()
    _token(client, owner.headers, "fcm-token-remind-0001")
    # A reminder WhatsApp refuses.
    monkeypatch.setattr(settings, "whatsapp_statement_template", "statement_ready")
    monkeypatch.setattr(sending, "template_status", lambda name: "APPROVED")

    def refuse(to, name, params):
        raise WhatsAppSendError("x", code=131026, reason="Message undeliverable")
    monkeypatch.setattr(sending, "send_whatsapp_template", refuse)
    cid = add_customer(client, owner.headers, full_name="Gupta Stores", mobile="9822200001")["id"]
    add_ledger(client, owner.headers, cid, type="credit", amount=5000, date=days_ago_iso(40), client_id="c1")
    client.post(f"{API}/customers/{cid}/statement-consent", headers=owner.headers, json={"status": "opted_in", "confirm": True})
    client.put(f"{API}/reminders/rules", headers=owner.headers, json={"enabled": True, "overdueDays": 3})
    clock["now"] = clock["now"].replace(hour=11)
    client.post(f"{API}/cron/reminders", headers={"X-Cron-Secret": "cr0n"})
    # A recurring expense that records itself.
    client.post(f"{API}/recurring-expenses", headers=owner.headers, json={
        "name": "Shop rent", "amount": 10000, "category": "Rent", "frequency": "monthly", "next_due_date": today_iso()})
    client.post(f"{API}/cron/recurring", headers={"X-Cron-Secret": "cr0n"})

    mine = [(title, data["type"]) for token, title, _, data in sent if token == "fcm-token-remind-0001"]
    assert ("⚠️ Reminder to Gupta Stores didn't go", "reminder_failed") in mine
    assert ("🔁 Shop rent recorded", "recurring_posted") in mine
    assert {i["type"] for i in _feed(client, owner.headers)} == {"reminder_failed", "recurring_posted"}


def test_tokens_move_to_whoever_signed_in_and_gone_ones_are_dropped(make_user, client, fcm):
    sent, gone, _, cron = fcm
    a, b = make_user(), make_user()
    _token(client, a.headers, "fcm-shared-phone-01")
    _token(client, b.headers, "fcm-shared-phone-01")  # B signed in on that phone
    cron()
    assert {t for t, *_ in sent if t == "fcm-shared-phone-01"} and \
        all(d["businessId"] == b.business["id"] for t, _, _, d in sent if t == "fcm-shared-phone-01")
    gone.add("fcm-shared-phone-01")
    from app.database import SessionLocal
    from app.models import PushToken, UserNotification
    with SessionLocal() as db:  # tomorrow's summary finds it gone
        db.query(UserNotification).filter(UserNotification.business_id == b.business["id"]).delete()
        db.commit()
    cron()
    with SessionLocal() as db:
        assert db.query(PushToken).filter(PushToken.token == "fcm-shared-phone-01").count() == 0
    assert client.request("DELETE", f"{API}/push/tokens", headers=a.headers,
                          json={"token": "fcm-shared-phone-01"}).status_code == 200


def test_the_fcm_request_itself(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    monkeypatch.setattr(settings, "fcm_service_account", json.dumps(
        {"project_id": "bolcash", "client_email": "push@bolcash.iam.gserviceaccount.com", "private_key": key,
         "token_uri": "https://oauth2.googleapis.com/token"}))
    push._cache.update(token=None, exp=0)
    calls = []

    class Resp:
        def __init__(self, code, body):
            self.status_code, self._body, self.text = code, body, json.dumps(body)

        def json(self):
            return self._body

        def raise_for_status(self):
            pass

    def post(url, **kw):
        calls.append((url, kw))
        if "oauth2" in url:
            return Resp(200, {"access_token": "ya29.test", "expires_in": 3600})
        if kw["json"]["message"]["token"] == "old":
            return Resp(404, {"error": {"status": "NOT_FOUND", "details": [{"errorCode": "UNREGISTERED"}]}})
        return Resp(200, {"name": "projects/bolcash/messages/1"})
    monkeypatch.setattr(push.httpx, "post", post)
    assert push.send(["new", "old"], "🟢 Today", "Income: ₹500", {"type": "daily_summary"}) == ["old"]
    sends = [kw for url, kw in calls if url.endswith("/messages:send")]
    assert calls[0][0] == "https://oauth2.googleapis.com/token"
    assert sends[0]["headers"] == {"Authorization": "Bearer ya29.test"}
    assert sends[0]["json"]["message"]["notification"] == {"title": "🟢 Today", "body": "Income: ₹500"}
    assert calls[1][0] == "https://fcm.googleapis.com/v1/projects/bolcash/messages:send"
    monkeypatch.setattr(settings, "fcm_service_account", "")
    assert push.send(["new"], "x", "y") == []  # off: nothing sent, nothing fails
