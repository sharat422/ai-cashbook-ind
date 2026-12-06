"""The Evening orders inbox (W6): retailers' WhatsApp orders pasted in as
they came, then triaged by a person — matched to the retailer and turned into a
W1 order (booked), or ignored with a reason. Nothing is read, parsed or posted
automatically: there's no WhatsApp provider yet, and triage is human by design
(the same trust rule as the marketing bot). The retailer is matched by phone
number with the same normalising as the customer list."""

import re
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import beats as beat_svc
from ..calc import IST
from ..database import get_db
from ..deps import get_current_membership
from ..errors import AppError
from ..models import (DRAFT_IGNORE_REASONS, BeatRetailer, Business, BusinessMember, Customer, Order, OrderDraft, User,
                      now_iso)
from ..rbac import DATA_VIEW, ENTRY_CREATE, role_can
from ..security import get_current_user
from ..validation import normalize_mobile, validate_notes, validate_text
from .orders import OrderLineBody, _dto as order_dto, new_order

router = APIRouter(tags=["order-drafts"])

PHONE_IN_TEXT = re.compile(r"(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}")


class DraftBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str | None = Field(default=None, alias="clientId", max_length=80)
    message: str = Field(min_length=1, max_length=4000)
    phone: str | None = Field(default=None, max_length=30)  # the sender, as shown in WhatsApp
    received_at: str | None = Field(default=None, alias="receivedAt")  # default: now
    customer_id: str | None = Field(default=None, alias="customerId")


class MatchBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    customer_id: str = Field(alias="customerId")


class ConvertBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str = Field(alias="clientId", min_length=1, max_length=80)  # the order's
    customer_id: str | None = Field(default=None, alias="customerId")  # default: the matched retailer
    beat_id: str | None = Field(default=None, alias="beatId")  # default: the retailer's beat, if one
    lines: list[OrderLineBody]


class IgnoreBody(BaseModel):
    reason: str  # duplicate | cancelled | unclear
    note: str | None = Field(default=None, max_length=280)


def _member(membership: tuple[Business, str]) -> tuple[Business, str]:
    if not (role_can(membership[1], ENTRY_CREATE) or role_can(membership[1], DATA_VIEW)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    return membership


def _writer(membership: tuple[Business, str]) -> tuple[Business, str]:
    if not role_can(membership[1], ENTRY_CREATE):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    return membership


def _owned(db: Session, business: Business, draft_id: str) -> OrderDraft:
    d = db.get(OrderDraft, draft_id)
    if d is None or d.business_id != business.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Draft not found")
    return d


def _match(db: Session, business: Business, phone: str) -> Customer | None:
    """The one retailer with this number (none if no one, or more than one)."""
    if len(phone) != 10:
        return None
    found = db.scalars(select(Customer).where(Customer.business_id == business.id, Customer.mobile == phone)).all()
    return found[0] if len(found) == 1 else None


def _received_at(value: str | None) -> str:
    now = datetime.now(IST)
    if not value:
        return now.isoformat(timespec="seconds")
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "receivedAt must be an ISO date-time.") from None
    at = at.replace(tzinfo=IST) if at.tzinfo is None else at.astimezone(IST)
    if at > now + timedelta(minutes=5):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A message can't arrive in the future.")
    return at.isoformat(timespec="seconds")


def _dtos(db: Session, business: Business, rows: list[OrderDraft]) -> list[dict]:
    customers = {c.id: c for c in db.scalars(select(Customer).where(
        Customer.id.in_({d.customer_id for d in rows if d.customer_id})))}
    orders = {o.id: o for o in db.scalars(select(Order).where(Order.id.in_({d.order_id for d in rows if d.order_id})))}
    names = dict(db.execute(select(BusinessMember.user_id, BusinessMember.display_name).where(
        BusinessMember.business_id == business.id, BusinessMember.user_id.in_({d.created_by for d in rows}))).all())
    out = []
    for d in rows:
        c = customers.get(d.customer_id)
        o = orders.get(d.order_id)
        out.append({"id": d.id, "status": d.status, "message": d.message, "phone": d.phone, "receivedAt": d.received_at,
                    "customerId": d.customer_id, "customerName": c.full_name if c else None,
                    "ignoreReason": d.ignore_reason, "note": d.note, "orderId": d.order_id,
                    "orderStatus": o.status if o else None, "createdByName": names.get(d.created_by) or "",
                    "closedAt": d.closed_at})
    return out


@router.post("/order-drafts")
def add_draft(
    body: DraftBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Paste a retailer's WhatsApp order in as it came. The retailer is matched
    by the number given (or one in the message) when exactly one has it."""
    business, _ = _writer(membership)
    client_id = validate_text(body.client_id, "Client ID", 80) if body.client_id else None
    if client_id and (found := db.scalars(select(OrderDraft).where(
            OrderDraft.business_id == business.id, OrderDraft.client_id == client_id)).first()):
        return _dtos(db, business, [found])[0]
    message = body.message.strip()
    if not message:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Paste the message.")
    phone = normalize_mobile(body.phone) if body.phone else ""
    if not phone and (m := PHONE_IN_TEXT.search(message)):
        phone = normalize_mobile(m.group(0))
    customer = None
    if body.customer_id:
        customer = db.get(Customer, body.customer_id)
        if customer is None or customer.business_id != business.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer not found")
    elif phone:
        customer = _match(db, business, phone)
    draft = OrderDraft(business_id=business.id, customer_id=customer.id if customer else None,
                       phone=phone or None, message=message, received_at=_received_at(body.received_at),
                       created_by=user.id, client_id=client_id)
    db.add(draft)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        found = db.scalars(select(OrderDraft).where(OrderDraft.business_id == business.id,
                                                    OrderDraft.client_id == client_id)).first()
        if found is None:
            raise
        draft = found
    return _dtos(db, business, [draft])[0]


@router.get("/order-drafts")
def list_drafts(
    which: str = Query("new", alias="status", pattern="^(new|all)$"),
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> list[dict]:
    """The inbox, newest first: new ones, or everything (last 200)."""
    business, _ = _member(membership)
    q = select(OrderDraft).where(OrderDraft.business_id == business.id)
    if which == "new":
        q = q.where(OrderDraft.status == "new")
    return _dtos(db, business, list(db.scalars(q.order_by(OrderDraft.received_at.desc()).limit(200))))


def _open(d: OrderDraft) -> None:
    if d.status != "new":
        raise AppError(409, "draft_closed", "This message was already turned into an order or ignored.")


@router.post("/order-drafts/{draft_id}/match")
def match_draft(
    draft_id: str,
    body: MatchBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    business, _ = _writer(membership)
    d = _owned(db, business, draft_id)
    _open(d)
    c = db.get(Customer, body.customer_id)
    if c is None or c.business_id != business.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer not found")
    d.customer_id = c.id
    db.commit()
    return _dtos(db, business, [d])[0]


@router.post("/order-drafts/{draft_id}/convert")
def convert_draft(
    draft_id: str,
    body: ConvertBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Turn the message into a W1 order (booked) with the lines a person built
    from it — on the retailer's beat when they're on exactly one the caller can
    work. The order keeps the message (its draft) for audit. Once."""
    business, role = _writer(membership)
    d = _owned(db, business, draft_id)
    client_id = validate_text(body.client_id, "Client ID", 80)
    if d.status == "converted" and d.order_id:
        order = db.get(Order, d.order_id)
        if order is not None and order.client_id == client_id:  # a retry: the same order
            return {"draft": _dtos(db, business, [d])[0], "order": order_dto(db, business, order)}
    _open(d)
    customer_id = body.customer_id or d.customer_id
    if not customer_id:
        raise AppError(422, "draft_unmatched", "Match the message to a retailer first.")
    beat_id = body.beat_id
    if beat_id is None:
        beats = [b for b in db.scalars(select(BeatRetailer.beat_id).where(BeatRetailer.customer_id == customer_id))]
        usable = []
        for b in beats:
            try:
                beat_svc.assert_beat_access(db, business, user, role, b)
                usable.append(b)
            except HTTPException:
                pass
        beat_id = usable[0] if len(usable) == 1 else None
    order = new_order(db, business, user, role, customer_id=customer_id, beat_id=beat_id, lines=body.lines,
                      client_id=client_id, ordered_at=d.received_at, draft_id=d.id)
    d.customer_id, d.status, d.order_id, d.closed_at = customer_id, "converted", order.id, now_iso()
    db.commit()
    return {"draft": _dtos(db, business, [d])[0], "order": order_dto(db, business, order)}


@router.post("/order-drafts/{draft_id}/ignore")
def ignore_draft(
    draft_id: str,
    body: IgnoreBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """Not an order: a duplicate, cancelled by the retailer, or unclear — the
    reason is required. No order is made."""
    business, _ = _writer(membership)
    d = _owned(db, business, draft_id)
    _open(d)
    if body.reason not in DRAFT_IGNORE_REASONS:
        raise AppError(422, "draft_reason_needed", "Say why: a duplicate, cancelled or unclear.")
    note = (body.note or "").strip() or None
    validate_notes(note, 280)
    d.status, d.ignore_reason, d.note, d.closed_at = "ignored", body.reason, note, now_iso()
    db.commit()
    return _dtos(db, business, [d])[0]
