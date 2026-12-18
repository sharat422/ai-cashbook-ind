from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import storage
from ..beats import assert_beat_access
from ..database import get_db
from ..deps import get_current_membership
from ..models import Business, BusinessMember, Customer, Expense, Income, LedgerEntry, User, in_books
from ..rbac import DATA_VIEW, role_can
from ..security import get_current_user

router = APIRouter()


@router.get("/uploads/{name}")
def receipt(name: str, membership: tuple[Business, str] = Depends(get_current_membership),
            user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    business, role = membership
    missing = HTTPException(404, "Attachment unavailable")
    if not storage.NAME.fullmatch(name):
        raise missing
    # The general membership resolver permits legacy creators. Documents require
    # a live membership even for a creator with a revoked owner row.
    if not db.scalar(select(BusinessMember.id).where(
            BusinessMember.business_id == business.id, BusinessMember.user_id == user.id,
            BusinessMember.status == "active", BusinessMember.role == role)):
        raise missing

    # Match the entire old path independent of a previous API hostname. Reject
    # ambiguous links across parents instead of choosing a tenant by row order.
    suffix = "/uploads/" + name
    parents = []
    for model in (Income, Expense):
        parents.extend(db.execute(select(model.business_id, model.id).where(
            model.attachment_url.endswith(suffix)).limit(2)).all())
    ledger = db.execute(select(Customer.business_id, LedgerEntry.beat_id, in_books())
                        .join(LedgerEntry, LedgerEntry.customer_id == Customer.id)
                        .where(LedgerEntry.attachment_url.endswith(suffix)).limit(2)).all()
    if len(parents) + len(ledger) != 1 or (parents or ledger)[0][0] != business.id:
        raise missing
    if not role_can(role, DATA_VIEW):
        if role != "staff" or not ledger or not ledger[0][1] or not ledger[0][2]:
            raise missing
        assert_beat_access(db, business, user, role, ledger[0][1])

    legacy, private = storage.paths(name)
    try:
        data = storage.read_object(private if private.exists() or private.is_symlink() else legacy)
    except OSError:
        raise missing
    if not storage.verified(name, data):
        raise missing
    return Response(data, media_type=storage.MIME[name.split(".")[1]], headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": 'attachment; filename="' + name + '"',
        "Content-Security-Policy": "default-src 'none'; sandbox",
    })
