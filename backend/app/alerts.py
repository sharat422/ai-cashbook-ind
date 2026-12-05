"""Notifications the server raises for the owner (the daily summary, a reminder
that didn't go, a recurring entry recorded by itself), on the channels their
preferences allow: push (push.py, FCM), WhatsApp to their own number
(notifications.py) and in-app (a feed the phone pulls into its 🔔 inbox).
Every one is recorded, so a day's summary goes once."""
from __future__ import annotations

import json
import logging
from datetime import datetime, time, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import push
from .calc import IST
from .models import Business, BusinessMember, NotificationPref, PushToken, User, UserNotification
from .notifications import send_whatsapp_text, whatsapp_configured

log = logging.getLogger("cashbook.alerts")
TYPES = ("daily_summary", "reminder_failed", "recurring_posted")
CHANNELS = ("push", "whatsapp", "in_app")
DEFAULT = {"push": True, "whatsapp": False, "in_app": True}
DEFAULT_SUMMARY_HOUR = 20


def prefs(db: Session, user_id: str) -> NotificationPref:
    p = db.scalars(select(NotificationPref).where(NotificationPref.user_id == user_id)).first()
    return p or NotificationPref(user_id=user_id, types="{}", daily_summary_hour=DEFAULT_SUMMARY_HOUR)


def channels(p: NotificationPref, kind: str) -> dict[str, bool]:
    chosen = json.loads(p.types or "{}").get(kind, {})
    return {c: bool(chosen.get(c, DEFAULT[c])) for c in CHANNELS}


def prefs_dto(p: NotificationPref) -> dict:
    return {"types": {k: channels(p, k) for k in TYPES}, "dailySummaryHour": p.daily_summary_hour,
            "pushReady": push.configured(), "whatsappReady": whatsapp_configured()}


def owners(db: Session, business: Business) -> list[User]:
    return list(db.scalars(select(User).join(BusinessMember, BusinessMember.user_id == User.id).where(
        BusinessMember.business_id == business.id, BusinessMember.role == "owner",
        BusinessMember.status == "active")))


def notify(db: Session, business: Business, kind: str, title: str, body: str, params: dict | None = None,
           users: list[User] | None = None) -> None:
    """Raise one notification for each owner (or `users`), on their channels. A
    failing channel never stops the caller."""
    for u in users if users is not None else owners(db, business):
        chosen = channels(prefs(db, u.id), kind)
        if not any(chosen.values()):
            continue
        sent = []
        if chosen["push"]:
            try:
                tokens = list(db.scalars(select(PushToken.token).where(PushToken.user_id == u.id)))
                for gone in push.send(tokens, title, body, {"type": kind, "businessId": business.id}):
                    db.query(PushToken).filter(PushToken.token == gone).delete()
                if tokens and push.configured():
                    sent.append("push")
            except Exception:  # noqa: BLE001 — push must never break the job that raised it
                log.exception("push failed for %s", kind)
        if chosen["whatsapp"] and whatsapp_configured():
            try:
                send_whatsapp_text(u.mobile, f"{title}\n{body}")
                sent.append("whatsapp")
            except Exception:  # noqa: BLE001
                log.exception("WhatsApp to the owner failed for %s", kind)
        if chosen["in_app"]:
            sent.append("in_app")
        db.add(UserNotification(user_id=u.id, business_id=business.id, kind=kind, title=title, body=body,
                                params=json.dumps(params or {}), in_app=chosen["in_app"], channels=",".join(sent)))


def feed_dto(n: UserNotification) -> dict:
    return {"id": n.id, "type": n.kind, "title": n.title, "body": n.body, "params": json.loads(n.params or "{}"),
            "businessId": n.business_id, "createdAt": n.created_at}


# --- The daily summary, at the owner's hour, with or without the app open -------

def summary(db: Session, business: Business, day: str) -> dict:
    """The day's figures, as the app's Daily summary screen gets them (GET /summary/daily)."""
    from .routers.daily_summary import daily_summary
    s = daily_summary(date=day, business=business, db=db)
    return {"date": day, "income": s["income"], "expense": s["expense"], "profit": s["profit"],
            "top": [(c["category"], c["amount"]) for c in s["top_expense_categories"][:3]]}


def _inr(x: float) -> str:
    from decimal import Decimal

    from .statements import inr, money
    return inr(money(Decimal(str(x))))


def summary_text(s: dict) -> tuple[str, str]:
    """The phone's own wording (daily-summary/domain/format.ts), for push."""
    profit = s["profit"] >= 0
    title = f"{'🟢' if profit else '🔴'} Today: {_inr(abs(s['profit']))} {'profit' if profit else 'loss'}"
    lines = [f"Income: {_inr(s['income'])}", f"Expense: {_inr(s['expense'])}"]
    if s["top"]:
        lines.append("Top spend: " + ", ".join(f"{c} {_inr(a)}" for c, a in s["top"]))
    return title, " · ".join(lines)


def run_daily(db: Session, now: datetime) -> int:
    """Each owner's summary of each business, once a day, from their hour (IST)."""
    day = now.date().isoformat()
    since = datetime.combine(now.date(), time(0), IST).astimezone(timezone.utc).isoformat()
    sent = 0
    for m, business in db.execute(select(BusinessMember, Business).join(Business, Business.id == BusinessMember.business_id)
                                  .where(BusinessMember.role == "owner", BusinessMember.status == "active")).all():
        p = prefs(db, m.user_id)
        if not any(channels(p, "daily_summary").values()) or now.hour < p.daily_summary_hour:
            continue
        done = db.scalars(select(UserNotification.id).where(
            UserNotification.user_id == m.user_id, UserNotification.business_id == business.id,
            UserNotification.kind == "daily_summary", UserNotification.created_at >= since)).first()
        user = db.get(User, m.user_id)
        if done or user is None:
            continue
        s = summary(db, business, day)
        title, body = summary_text(s)
        notify(db, business, "daily_summary", title, body,
               {"date": day, "income": s["income"], "expense": s["expense"], "profit": s["profit"]}, users=[user])
        db.commit()
        sent += 1
    return sent
