"""Proof of delivery and the driver's day (W2). The godown bills an order at
dispatch (orders.bill_order); at the door the driver confirms what was taken,
who took it, and a signature or photo. Anything not taken goes back by a
reversal bill — billing.cancel, the one returns path — so the retailer's
ledger and the stock are right in the same step, and it goes back on the
order. A refusal or a missed shop is an outcome with a reason. The driver's
day closes only when every order they carried has an outcome."""

import base64
import json
import re
from collections import defaultdict
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import billing, stock
from ..calc import today_iso
from ..database import get_db
from ..deps import get_current_membership
from ..errors import AppError
from ..models import (DELIVERY_REASONS, Beat, Bill, BillLine, Business, BusinessMember, Customer, Delivery,
                      DeliveryProof, DriverDay, LedgerEntry, Order, OrderLine, User, now_iso)
from ..rbac import DATA_VIEW, ENTRY_CREATE, role_can
from ..security import get_current_user
from ..validation import validate_date, validate_notes, validate_text
from .orders import OPEN, _owned as _owned_order, _remaining

router = APIRouter(tags=["deliveries"])

FINAL = ("delivered", "short", "refused")  # a bill's delivery is settled by one of these
PATH_RE = re.compile(r"^[ML](?:\d{1,4}(?:\.\d{1,2})?[ ,]\d{1,4}(?:\.\d{1,2})?)(?:[ ,]?[ML]?\d{1,4}(?:\.\d{1,2})?[ ,]\d{1,4}(?:\.\d{1,2})?)*$")
PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_PHOTO = 2_500_000  # bytes, after decoding: the phone sends it compressed


class PodLine(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    item_id: str = Field(alias="itemId")
    quantity: str | float  # what the retailer took (default: what was billed)


class ProofBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    kind: str  # signature | photo
    # signature: the strokes ("M10 20 L11 22 …"), drawn on a width × height pad
    strokes: list[str] = Field(default_factory=list, max_length=200)
    width: int = Field(default=300, ge=50, le=2000)
    height: int = Field(default=150, ge=50, le=2000)
    # photo: the signed invoice, compressed on the phone
    content_type: str | None = Field(default=None, alias="contentType")
    data: str | None = Field(default=None, max_length=3_500_000)  # base64


class DeliveryBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str = Field(alias="clientId", min_length=1, max_length=80)
    bill_id: str | None = Field(default=None, alias="billId")
    order_id: str | None = Field(default=None, alias="orderId")  # an order not yet billed: refused / not attempted
    outcome: str  # delivered (short is worked out from the lines) | refused | not_attempted
    reason: str | None = None
    note: str | None = Field(default=None, max_length=280)
    receiver_name: str | None = Field(default=None, alias="receiverName", max_length=100)
    lines: list[PodLine] = Field(default_factory=list)
    proof: ProofBody | None = None


class CloseBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    date: str | None = None
    user_id: str | None = Field(default=None, alias="userId")  # the owner closing for a driver


# ------------------------------------------------------------------ helpers

def _member(membership: tuple[Business, str], permission: str = ENTRY_CREATE) -> tuple[Business, str]:
    if not role_can(membership[1], permission):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    return membership


def _proof(p: ProofBody) -> tuple[str, str, bytes]:
    """(kind, content type, bytes). A signature is rebuilt here as an SVG of
    plain paths from the strokes alone — nothing the phone sends is stored as
    markup. A photo must be a real JPEG / PNG / WebP of a sensible size."""
    if p.kind == "signature":
        strokes = [s.strip() for s in p.strokes if s.strip()]
        if not strokes or any(len(s) > 20_000 or not PATH_RE.match(s) for s in strokes):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The signature is empty or unreadable. Sign again.")
        paths = "".join(f'<path d="{s}"/>' for s in strokes)
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {p.width} {p.height}" '
               f'fill="none" stroke="#111827" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">'
               f'{paths}</svg>')
        return "signature", "image/svg+xml", svg.encode()
    if p.kind == "photo":
        if p.content_type not in PHOTO_TYPES or not p.data:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Attach a JPEG, PNG or WebP photo.")
        try:
            data = base64.b64decode(p.data, validate=True)
        except ValueError:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The photo couldn't be read. Take it again.") from None
        magic = {"image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG", "image/webp": b"RIFF"}[p.content_type]
        if not data.startswith(magic):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The photo couldn't be read. Take it again.")
        if len(data) > MAX_PHOTO:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "The photo is too large.")
        return "photo", p.content_type, data
    raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A proof is a signature or a photo.")


def _bill_for(db: Session, business: Business, user: User, role: str, bill_id: str) -> Bill:
    """A bill the caller may confirm: the owner any; staff one on their van,
    one they made, or one of an order they can see."""
    bill = db.get(Bill, bill_id)
    if bill is None or bill.business_id != business.id or bill.reverses_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Bill not found")
    if not role_can(role, DATA_VIEW) and user.id not in (bill.van_user_id, bill.created_by):
        order = db.get(Order, bill.order_id) if bill.order_id else None
        if order is None or user.id not in (order.created_by, order.van_user_id):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Bill not found")
    return bill


def _settled(db: Session, bill_ids) -> set[str]:
    ids = [b for b in bill_ids if b]
    return set(db.scalars(select(Delivery.bill_id).where(Delivery.bill_id.in_(ids), Delivery.outcome.in_(FINAL)))) if ids else set()


def _names(db: Session, business: Business, user_ids) -> dict[str, str]:
    ids = [i for i in set(user_ids) if i]
    if not ids:
        return {}
    rows = db.execute(select(User.id, User.mobile, BusinessMember.display_name)
                      .join(BusinessMember, BusinessMember.user_id == User.id)
                      .where(BusinessMember.business_id == business.id, User.id.in_(ids))).all()
    return {uid: name or mobile for uid, mobile, name in rows}


def _dtos(db: Session, business: Business, rows: list[Delivery]) -> list[dict]:
    bills = {b.id: b for b in db.scalars(select(Bill).where(
        Bill.id.in_({r.bill_id for r in rows if r.bill_id} | {r.reversal_bill_id for r in rows if r.reversal_bill_id})))}
    customers = {c.id: c.full_name for c in db.scalars(select(Customer).where(Customer.id.in_({r.customer_id for r in rows})))}
    beats = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.id.in_({r.beat_id for r in rows if r.beat_id})))}
    proofs = dict(db.execute(select(DeliveryProof.delivery_id, DeliveryProof.kind)
                             .where(DeliveryProof.delivery_id.in_([r.id for r in rows]))).all()) if rows else {}
    people = _names(db, business, [r.driver_user_id for r in rows])
    out = []
    for r in rows:
        bill, rev = bills.get(r.bill_id), bills.get(r.reversal_bill_id)
        out.append({"id": r.id, "day": r.day, "outcome": r.outcome, "reason": r.reason, "note": r.note,
                    "receiverName": r.receiver_name, "orderId": r.order_id, "billId": r.bill_id,
                    "billNumber": bill.bill_number if bill else None, "customerId": r.customer_id,
                    "customerName": customers.get(r.customer_id, ""), "beatId": r.beat_id,
                    "beatName": beats.get(r.beat_id), "driverId": r.driver_user_id,
                    "driverName": people.get(r.driver_user_id, ""), "lines": json.loads(r.lines or "[]"),
                    "proofKind": proofs.get(r.id),
                    "reversal": {"id": rev.id, "billNumber": rev.bill_number, "total": f"{rev.total:.2f}"} if rev else None,
                    "createdAt": r.created_at})
    return out


# ------------------------------------------------------------------ at the door

@router.post("/deliveries")
def record_delivery(
    body: DeliveryBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """What happened at the door, once per bill (a retry returns the first).
    delivered: the quantities taken (default all of the bill); less than billed
    is 'short' and needs a reason — the rest goes back by a reversal bill and
    back on the order. refused: all of it goes back (or, an order not billed yet,
    nothing moves) and the order is closed as refused. not_attempted: nothing
    moves; it's the day's outcome (shop closed, address…)."""
    business, role = _member(membership)
    client_id = validate_text(body.client_id, "Client ID", 80)
    found = db.scalars(select(Delivery).where(Delivery.business_id == business.id, Delivery.client_id == client_id)).first()
    if found is not None:
        return _dtos(db, business, [found])[0]
    if body.outcome not in ("delivered", "refused", "not_attempted"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Outcome must be delivered, refused or not attempted.")
    if body.reason is not None and body.reason not in DELIVERY_REASONS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown reason.")
    note = (body.note or "").strip() or None
    validate_notes(note, 280)
    receiver = (body.receiver_name or "").strip() or None
    day = today_iso()

    bill = _bill_for(db, business, user, role, body.bill_id) if body.bill_id else None
    order = (db.get(Order, bill.order_id) if bill and bill.order_id
             else _owned_order(db, business, user, role, body.order_id) if body.order_id else None)
    if bill is None and order is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Say which bill or order this is.")

    outcome, short, snapshot = body.outcome, {}, []
    if bill is not None:
        if bill.id in _settled(db, [bill.id]):
            raise AppError(409, "delivery_settled", "This bill's delivery is already confirmed.")
        lines = [ln for ln in db.scalars(select(BillLine).where(BillLine.bill_id == bill.id)) if billing.open_qty(ln) > 0]
        if not lines:
            raise AppError(409, "delivery_settled", "This bill's delivery is already confirmed.")
        taken = {x.item_id: stock.quantity(x.quantity, allow_zero=True) for x in body.lines}
        for ln in lines:
            billed = billing.open_qty(ln)
            # Delivered: what the driver entered (default all of it). Refused: none.
            # Not attempted: nothing moves, so nothing is short.
            got = taken.get(ln.item_id, billed) if outcome == "delivered" else stock.ZERO
            if got > billed:
                raise AppError(422, "delivery_over_billed", f"Only {billing._qty(billed)} of {ln.item_name} was billed.",
                               item=ln.item_name, qty=billing._qty(billed))
            if outcome != "not_attempted" and billed - got > 0:
                short[ln.item_id] = billed - got
            snapshot.append({"itemId": ln.item_id, "name": ln.item_name, "unit": ln.unit, "billed": billing._qty(billed),
                             "delivered": billing._qty(got if outcome != "not_attempted" else stock.ZERO),
                             "short": billing._qty(short.get(ln.item_id, stock.ZERO))})
        if outcome == "delivered" and short:
            outcome = "short"
        if outcome == "delivered" and not any(Decimal(s["delivered"]) > 0 for s in snapshot):
            outcome = "refused"  # nothing taken is a refusal
    elif outcome == "delivered":
        raise AppError(422, "order_not_billed", "Bill this order before confirming its delivery.")
    elif order.status not in OPEN:
        raise AppError(409, "order_closed", "This order is already billed, refused or cancelled.")
    else:  # an order not billed yet, refused or missed at the door: nothing moves
        snapshot = [{"itemId": ln.item_id, "name": ln.item_name, "unit": ln.unit, "billed": "0.000",
                     "delivered": "0.000", "short": billing._qty(_remaining(ln))}
                    for ln in db.scalars(select(OrderLine).where(OrderLine.order_id == order.id).order_by(OrderLine.id))]

    if outcome != "delivered" and not body.reason:
        raise AppError(422, "delivery_reason_needed", "Pick a reason for what wasn't delivered.")
    if outcome in ("delivered", "short") and not receiver:
        raise AppError(422, "delivery_receiver_needed", "Enter the name of the person who received the goods.")
    if receiver:
        validate_text(receiver, "Receiver", 100)

    rev = None
    if short:  # back by a reversal bill: stock to where it came from, the retailer's ledger down
        rev = billing.cancel(db, business, user, bill.id, None, day, quantities=short, commit=False)
    if order is not None:
        if short:
            for ln in db.scalars(select(OrderLine).where(OrderLine.order_id == order.id)):
                if ln.item_id in short:
                    ln.delivered_qty = max(Decimal(ln.delivered_qty) - short[ln.item_id], Decimal("0"))
        if outcome == "refused":
            order.status, order.cancelled_at = "refused", now_iso()
        elif outcome == "short" and order.status == "billed":
            order.status = "part_billed"  # what came back is on the order again
    delivery = Delivery(business_id=business.id, customer_id=bill.customer_id if bill else order.customer_id,
                        order_id=order.id if order else None, bill_id=bill.id if bill else None,
                        beat_id=order.beat_id if order else None, driver_user_id=user.id, day=day, outcome=outcome,
                        reason=body.reason if outcome != "delivered" else None, note=note, receiver_name=receiver,
                        lines=json.dumps(snapshot), reversal_bill_id=rev.id if rev else None, client_id=client_id)
    db.add(delivery)
    db.flush()
    if body.proof is not None:
        kind, content_type, data = _proof(body.proof)
        db.add(DeliveryProof(business_id=business.id, delivery_id=delivery.id, kind=kind,
                             content_type=content_type, data=data))
    try:
        db.commit()
    except IntegrityError:  # the same confirmation raced in twice: keep the first
        db.rollback()
        found = db.scalars(select(Delivery).where(Delivery.business_id == business.id,
                                                  Delivery.client_id == client_id)).first()
        if found is not None:
            return _dtos(db, business, [found])[0]
        raise
    return _dtos(db, business, [delivery])[0]


@router.get("/deliveries/{delivery_id}/proof")
def delivery_proof(
    delivery_id: str,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """The signature or photo, for the owner and accountant or the driver who took it."""
    business, role = membership
    d = db.get(Delivery, delivery_id)
    p = db.scalars(select(DeliveryProof).where(DeliveryProof.delivery_id == delivery_id)).first()
    if d is None or d.business_id != business.id or p is None or not (role_can(role, DATA_VIEW) or d.driver_user_id == user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No proof for this delivery.")
    return {"kind": p.kind, "contentType": p.content_type, "data": base64.b64encode(p.data).decode()}


# ------------------------------------------------------------------ the driver's day

def _runs(db: Session, business: Business, day: str, user_id: str | None = None) -> dict[str, list[Order]]:
    """{driver: orders they carry that need an outcome today}: orders loaded on
    their van and not fully billed, or billed with a bill not yet confirmed;
    plus any order they recorded an outcome for today."""
    q = select(Order).where(Order.business_id == business.id, Order.van_user_id.is_not(None),
                            Order.status.in_(("loaded", "part_billed", "billed")))
    if user_id:
        q = q.where(Order.van_user_id == user_id)
    orders = db.scalars(q).all()
    bills: dict[str, list[str]] = defaultdict(list)
    for bid, oid in db.execute(select(Bill.id, Bill.order_id).where(
            Bill.order_id.in_([o.id for o in orders]), Bill.reverses_id.is_(None))).all():
        bills[oid].append(bid)
    settled = _settled(db, [b for ids in bills.values() for b in ids])
    run: dict[str, dict[str, Order]] = defaultdict(dict)
    for o in orders:
        if o.status != "billed" or any(b not in settled for b in bills[o.id]):
            run[o.van_user_id][o.id] = o
    dq = select(Delivery).where(Delivery.business_id == business.id, Delivery.day == day, Delivery.order_id.is_not(None))
    if user_id:
        dq = dq.where(Delivery.driver_user_id == user_id)
    for d in db.scalars(dq):
        if d.order_id not in run[d.driver_user_id]:
            o = db.get(Order, d.order_id)
            if o is not None:
                run[d.driver_user_id][o.id] = o
    return {u: list(os.values()) for u, os in run.items()}


def _day(db: Session, business: Business, user_id: str, day: str) -> dict:
    orders = _runs(db, business, day, user_id).get(user_id, [])
    done = db.scalars(select(Delivery).where(Delivery.business_id == business.id, Delivery.day == day,
                                             Delivery.driver_user_id == user_id).order_by(Delivery.created_at)).all()
    latest = {d.order_id: d for d in done if d.order_id}
    customers = {c.id: c.full_name for c in db.scalars(select(Customer).where(Customer.id.in_({o.customer_id for o in orders})))}
    beats = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.id.in_({o.beat_id for o in orders if o.beat_id})))}
    bills: dict[str, list[Bill]] = defaultdict(list)
    for b in db.scalars(select(Bill).where(Bill.order_id.in_([o.id for o in orders]), Bill.reverses_id.is_(None))
                        .order_by(Bill.created_at)):
        bills[b.order_id].append(b)
    settled = _settled(db, [b.id for bs in bills.values() for b in bs])
    run = []
    for o in sorted(orders, key=lambda o: ((beats.get(o.beat_id) or "~").lower(), customers.get(o.customer_id, ""))):
        d = latest.get(o.id)
        run.append({"orderId": o.id, "customerName": customers.get(o.customer_id, ""), "beatName": beats.get(o.beat_id),
                    "status": o.status, "outcome": d.outcome if d else None, "reason": d.reason if d else None,
                    "bills": [{"id": b.id, "billNumber": b.bill_number, "total": f"{b.total:.2f}",
                               "confirmed": b.id in settled} for b in bills[o.id]]})
    # Cash the driver took today (their payments; the method is encrypted, so it's read here, not in SQL).
    cash = sum((Decimal(str(e.amount)) for e in db.scalars(select(LedgerEntry).join(Customer, Customer.id == LedgerEntry.customer_id)
               .where(Customer.business_id == business.id, LedgerEntry.salesman_id == user_id,
                      LedgerEntry.type == "payment", LedgerEntry.date == day))
                if (e.payment_method or "").lower() == "cash"), Decimal("0"))
    rows = _dtos(db, business, list(done))
    closed = db.scalars(select(DriverDay).where(DriverDay.business_id == business.id, DriverDay.user_id == user_id,
                                                DriverDay.day == day)).first()
    count = lambda *o: sum(1 for d in done if d.outcome in o)  # noqa: E731
    return {
        "date": day, "userId": user_id, "name": _names(db, business, [user_id]).get(user_id, ""),
        "closedAt": closed.closed_at if closed else None,
        "run": run, "missing": [r["orderId"] for r in run if r["outcome"] is None],
        "delivered": count("delivered"), "short": count("short"), "refused": count("refused"),
        "notAttempted": count("not_attempted"), "pods": count("delivered", "short"),
        "proofs": sum(1 for r in rows if r["proofKind"]), "cashCollected": f"{cash:.2f}",
        "returns": [{"billNumber": r["reversal"]["billNumber"], "customerName": r["customerName"],
                     "total": r["reversal"]["total"]} for r in rows if r["reversal"]],
        "exceptions": [r for r in rows if r["outcome"] != "delivered"],
        "deliveries": rows,
    }


def _whose(role: str, user: User, user_id: str | None) -> str:
    if user_id and user_id != user.id and not role_can(role, DATA_VIEW):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only see your own day.")
    return user_id or user.id


@router.get("/deliveries/day")
def driver_day(
    date: str | None = None,
    user_id: str | None = Query(None, alias="userId"),
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """The driver's settlement for a day: what they carried and its outcome,
    PODs and proofs, cash taken, returns, exceptions, and whether it's closed."""
    business, role = membership
    if not (role_can(role, ENTRY_CREATE) or role_can(role, DATA_VIEW)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    return _day(db, business, _whose(role, user, user_id), validate_date(date) if date else today_iso())


@router.post("/deliveries/day/close")
def close_day(
    body: CloseBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Close the driver's day — refused while an order they carried has no
    outcome. Closing twice is fine (the first close stands)."""
    business, role = _member(membership)
    uid = _whose(role, user, body.user_id)
    day = validate_date(body.date) if body.date else today_iso()
    summary = _day(db, business, uid, day)
    if summary["closedAt"]:
        return summary
    if summary["missing"]:
        names = ", ".join(r["customerName"] for r in summary["run"] if r["outcome"] is None)
        raise AppError(409, "day_outcomes_missing", f"{len(summary['missing'])} order(s) still need an outcome: {names}.",
                       count=str(len(summary["missing"])), names=names)
    db.add(DriverDay(business_id=business.id, user_id=uid, day=day, closed_by=user.id,
                     summary=json.dumps({k: summary[k] for k in ("delivered", "short", "refused", "notAttempted",
                                                                "pods", "proofs", "cashCollected")})))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
    return _day(db, business, uid, day)


# ------------------------------------------------------------------ the owner's view

@router.get("/deliveries/status")
def delivery_status(
    date: str | None = None,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """Per beat for the day: each order out with a driver, and what happened —
    delivered / short / refused / not attempted, or no outcome yet; and each
    driver's day (closed or not)."""
    business, _ = _member(membership, DATA_VIEW)
    day = validate_date(date) if date else today_iso()
    runs = _runs(db, business, day)
    done = db.scalars(select(Delivery).where(Delivery.business_id == business.id, Delivery.day == day,
                                             Delivery.order_id.is_not(None)).order_by(Delivery.created_at)).all()
    latest = {d.order_id: d for d in done}
    orders = {o.id: (driver, o) for driver, os in runs.items() for o in os}
    customers = {c.id: c.full_name for c in db.scalars(select(Customer).where(
        Customer.id.in_({o.customer_id for _, o in orders.values()})))}
    beats = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.business_id == business.id))}
    people = _names(db, business, list(runs))
    groups: dict[str | None, dict] = {}
    for oid, (driver, o) in orders.items():
        d = latest.get(oid)
        g = groups.setdefault(o.beat_id, {"beatId": o.beat_id, "beatName": beats.get(o.beat_id), "orders": [],
                                          "counts": {"delivered": 0, "short": 0, "refused": 0, "not_attempted": 0,
                                                     "pending": 0}})
        state = d.outcome if d else "pending"
        g["counts"][state] += 1
        g["orders"].append({"orderId": oid, "customerName": customers.get(o.customer_id, ""), "driverId": driver,
                            "driverName": people.get(driver, ""), "status": state,
                            "reason": d.reason if d else None, "deliveryId": d.id if d else None})
    closed = {r.user_id: r.closed_at for r in db.scalars(select(DriverDay).where(
        DriverDay.business_id == business.id, DriverDay.day == day))}
    return {
        "date": day,
        "beats": sorted(groups.values(), key=lambda g: (g["beatId"] is None, (g["beatName"] or "").lower())),
        "drivers": [{"userId": u, "name": people.get(u, ""), "closedAt": closed.get(u),
                     "missing": sum(1 for o in os if o.id not in latest)} for u, os in sorted(runs.items())],
    }
