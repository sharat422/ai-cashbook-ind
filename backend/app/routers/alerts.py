import json

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import alerts as svc
from .. import statement_send as sending
from ..database import get_db
from ..deps import check_cron_secret, get_current_membership
from ..models import Business, PushToken, User, UserNotification, now_iso
from ..security import get_current_user

router = APIRouter(tags=["alerts"])


class TokenBody(BaseModel):
    token: str = Field(min_length=10, max_length=4096)
    platform: str = "android"  # android | ios


class PrefsBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    types: dict[str, dict[str, bool]] = {}
    daily_summary_hour: int | None = Field(default=None, alias="dailySummaryHour", ge=0, le=23)


@router.post("/push/tokens")
def register_token(body: TokenBody, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """This phone's push token, on login (and when FCM rotates it): pushes for the
    signed-in person reach it. A token moves to whoever signed in on it last."""
    if body.platform not in ("android", "ios"):
        raise HTTPException(422, "Platform must be android or ios.")
    row = db.scalars(select(PushToken).where(PushToken.token == body.token)).first()
    if row is None:
        db.add(PushToken(token=body.token, user_id=user.id, platform=body.platform))
    else:
        row.user_id, row.platform, row.last_seen_at = user.id, body.platform, now_iso()
    db.commit()
    return {"registered": True}


@router.delete("/push/tokens")
def forget_token(body: TokenBody, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """On sign-out: this phone stops getting this person's pushes."""
    db.query(PushToken).filter(PushToken.token == body.token, PushToken.user_id == user.id).delete()
    db.commit()
    return {"registered": False}


@router.get("/notifications/preferences")
def get_prefs(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return svc.prefs_dto(svc.prefs(db, user.id))


@router.put("/notifications/preferences")
def save_prefs(body: PrefsBody, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Which notifications, on which channels (push / WhatsApp / in-app), and the
    daily summary's hour (IST). Unknown types or channels are refused."""
    p = svc.prefs(db, user.id)
    if p.id is None:
        db.add(p)
    current = json.loads(p.types or "{}")
    for kind, chosen in body.types.items():
        if kind not in svc.TYPES or set(chosen) - set(svc.CHANNELS):
            raise HTTPException(422, f"Unknown notification type or channel: {kind}.")
        current[kind] = {**svc.channels(p, kind), **chosen}
    p.types = json.dumps(current)
    if body.daily_summary_hour is not None:
        p.daily_summary_hour = body.daily_summary_hour
    p.updated_at = now_iso()
    db.commit()
    return svc.prefs_dto(p)


@router.get("/notifications/feed")
def feed(
    after: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """This person's in-app notifications for this business, oldest first after
    `after` (the last one the phone has): the phone adds them to its inbox."""
    business, _ = membership
    q = select(UserNotification).where(UserNotification.user_id == user.id,
                                       UserNotification.business_id == business.id,
                                       UserNotification.in_app.is_(True))
    if after:
        q = q.where(UserNotification.created_at > after)
    return [svc.feed_dto(n) for n in db.scalars(q.order_by(UserNotification.created_at).limit(limit))]


@router.post("/cron/daily-summary")
def run_daily_summary(request: Request, db: Session = Depends(get_db)) -> dict:
    """Called hourly by .github/workflows/daily-summary.yml with the cron secret:
    each owner's summary once a day from their hour. Safe to call any time."""
    check_cron_secret(request)
    return {"sent": svc.run_daily(db, sending.ist_now())}
