"""Orders (W1): booked on the beat, worked from the godown's queue, delivered
later. Booking takes no stock. A delivery makes a bill through billing.save —
the one billing path — so stock, the retailer's credit and schemes work exactly
as for any bill, on what was actually delivered. Ordered and delivered
quantities are stored, so the fill rate is the server's sum."""

from collections import defaultdict
from datetime import date as Date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import beats as beat_svc
from .. import billing, stock
from ..calc import IST, today_iso
from ..database import get_db
from ..deps import get_current_membership
from ..discards import refuse_if_discarded
from ..errors import AppError
from ..models import (Beat, BeatRetailer, Bill, Business, BusinessMember, Customer, Item, Order, OrderDraft, OrderLine,
                      User, Visit, now_iso)
from ..rbac import DATA_VIEW, ENTRY_CREATE, ENTRY_EDIT, role_can
from ..security import get_current_user
from ..validation import validate_date, validate_text

router = APIRouter(tags=["orders"])

OPEN = ("booked", "loaded", "part_billed")  # still on the godown's queue
ZERO = Decimal("0.000")


class OrderLineBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    item_id: str = Field(alias="itemId")
    quantity: str | float
    rate: str | float | None = None  # the owner's agreed rate; default the item's price


class DeliverLineBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    item_id: str = Field(alias="itemId")
    quantity: str | float


class OrderBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str | None = Field(default=None, alias="clientId", max_length=80)
    customer_id: str = Field(alias="customerId")
    beat_id: str | None = Field(default=None, alias="beatId")
    # When it was booked (an order made offline syncs later): its day counts for the fill rate.
    ordered_at: str | None = Field(default=None, alias="orderedAt")
    lines: list[OrderLineBody]


class RateBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    item_id: str = Field(alias="itemId")
    rate: str | float | None = None  # None: back to the item's price


class RatesBody(BaseModel):
    lines: list[RateBody]


class LoadBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    van_user_id: str | None = Field(default=None, alias="vanUserId")  # None: back to the godown


class DeliverBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str = Field(alias="clientId", min_length=1, max_length=80)  # the bill's: a retry makes no 2nd bill
    date: str | None = None  # the bill's date; default today
    lines: list[DeliverLineBody]
    acknowledge_over_limit: bool = Field(default=False, alias="acknowledgeOverLimit")  # M1: owner only


# ------------------------------------------------------------------ helpers

def _member(membership: tuple[Business, str], permission: str = ENTRY_CREATE) -> tuple[Business, str]:
    if not role_can(membership[1], permission):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    return membership


def _sees_all(role: str) -> bool:
    return role_can(role, DATA_VIEW)


def _owned(db: Session, business: Business, user: User, role: str, order_id: str) -> Order:
    """The order, if the caller may see it: the owner and accountant every one,
    staff the ones they booked or that are loaded on their van."""
    order = db.get(Order, order_id)
    if (order is None or order.business_id != business.id
            or not (_sees_all(role) or user.id in (order.created_by, order.van_user_id))):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    return order


def _booked_at(value: str | None) -> str:
    """When the order was booked, in IST: now, or the phone's time for one made
    offline (never in the future)."""
    now = datetime.now(IST)
    if not value:
        return now.isoformat(timespec="seconds")
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "orderedAt must be an ISO date-time.") from None
    at = at.replace(tzinfo=IST) if at.tzinfo is None else at.astimezone(IST)
    if at > now + timedelta(minutes=5):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "An order can't be booked in the future.")
    return at.isoformat(timespec="seconds")


def _owner_rates(role: str, rates) -> None:
    """Only the owner agrees a rate (as on bills); staff book at the item's price."""
    if any(r not in (None, "") for r in rates) and not role_can(role, ENTRY_EDIT):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can change a rate.")


def _remaining(ln: OrderLine) -> Decimal:
    return Decimal(ln.ordered_qty) - Decimal(ln.delivered_qty)


def _lines(db: Session, order_ids: list[str]) -> dict[str, list[OrderLine]]:
    out: dict[str, list[OrderLine]] = defaultdict(list)
    if order_ids:
        for ln in db.scalars(select(OrderLine).where(OrderLine.order_id.in_(order_ids)).order_by(OrderLine.id)):
            out[ln.order_id].append(ln)
    return out


def _shortages(db: Session, business: Business) -> dict[str, Decimal]:
    """{order line id: short qty} for every open order. First booked, first
    served: each takes from the stock on hand (godown and vans), and what the
    earlier orders already need isn't there for the later ones. Items that
    don't track stock are never short. (Free goods from schemes aren't counted.)"""
    orders = db.scalars(select(Order).where(Order.business_id == business.id, Order.status.in_(OPEN))
                        .order_by(Order.ordered_at, Order.id)).all()
    lines = _lines(db, [o.id for o in orders])
    ids = {ln.item_id for o in orders for ln in lines[o.id]}
    tracked = set(db.scalars(select(Item.id).where(Item.business_id == business.id, Item.id.in_(ids),
                                                    Item.track_stock.is_(True))).all()) if ids else set()
    levels = stock.saleable_levels(db, business, list(tracked))
    left = {i: sum(levels.get(i, {}).values(), ZERO) for i in tracked}
    short: dict[str, Decimal] = {}
    for o in orders:
        for ln in lines[o.id]:
            need = _remaining(ln)
            if ln.item_id not in tracked:
                short[ln.id] = ZERO
                continue
            have = max(left[ln.item_id], ZERO)
            short[ln.id] = max(need - have, ZERO)
            left[ln.item_id] = have - min(need, have)
    return short


def _pct(ordered: Decimal, delivered: Decimal) -> str | None:
    """"60", "66.7", "100" — delivered ÷ ordered; None when nothing was ordered."""
    if ordered <= 0:
        return None
    p = (delivered / ordered * 100).quantize(Decimal("0.1"))
    return f"{p:f}".rstrip("0").rstrip(".") if "." in f"{p:f}" else f"{p:f}"


def _counts(order: Order, lines: list[OrderLine]) -> tuple[Decimal, Decimal] | None:
    """(ordered, delivered) for the fill rate; an order cancelled or refused
    with nothing delivered doesn't count (the retailer's choice, not a shortfall)."""
    ordered = sum((Decimal(ln.ordered_qty) for ln in lines), ZERO)
    delivered = sum((Decimal(ln.delivered_qty) for ln in lines), ZERO)
    if order.status in ("cancelled", "refused") and delivered == 0:
        return None
    return ordered, delivered


def _names(db: Session, business: Business, user_ids) -> dict[str, str]:
    ids = [i for i in set(user_ids) if i]
    if not ids:
        return {}
    rows = db.execute(select(User.id, User.mobile, BusinessMember.display_name)
                      .join(BusinessMember, BusinessMember.user_id == User.id)
                      .where(BusinessMember.business_id == business.id, User.id.in_(ids))).all()
    return {uid: name or mobile for uid, mobile, name in rows}


def _dtos(db: Session, business: Business, orders: list[Order], short: dict[str, Decimal] | None = None) -> list[dict]:
    lines = _lines(db, [o.id for o in orders])
    short = short if short is not None else _shortages(db, business)
    customers = {c.id: c for c in db.scalars(select(Customer).where(Customer.id.in_({o.customer_id for o in orders})))}
    beats = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.id.in_({o.beat_id for o in orders if o.beat_id})))}
    people = _names(db, business, [o.created_by for o in orders] + [o.van_user_id for o in orders])
    drafts = {d.id: d for d in db.scalars(select(OrderDraft).where(
        OrderDraft.id.in_({o.draft_id for o in orders if o.draft_id})))}
    item_ids = {ln.item_id for o in orders for ln in lines[o.id]}
    price = dict(db.execute(select(Item.id, Item.sale_price).where(Item.business_id == business.id,
                                                                   Item.id.in_(item_ids))).all()) if item_ids else {}
    bills: dict[str, list[Bill]] = defaultdict(list)
    for b in db.scalars(select(Bill).where(Bill.order_id.in_([o.id for o in orders])).order_by(Bill.created_at)):
        bills[b.order_id].append(b)
    out = []
    for o in orders:
        counts = _counts(o, lines[o.id])
        c = customers.get(o.customer_id)
        out.append({
            "id": o.id, "status": o.status, "customerId": o.customer_id,
            "customerName": c.full_name if c else "", "beatId": o.beat_id, "beatName": beats.get(o.beat_id),
            "createdBy": o.created_by, "createdByName": people.get(o.created_by, ""),
            "vanUserId": o.van_user_id, "vanUserName": people.get(o.van_user_id) if o.van_user_id else None,
            "orderedOn": o.ordered_on, "orderedAt": o.ordered_at, "loadedAt": o.loaded_at,
            "deliveredAt": o.delivered_at, "cancelledAt": o.cancelled_at,
            "fillRate": _pct(*counts) if counts else None,
            # W6: booked from a WhatsApp message (the text, as it came, for audit).
            "whatsapp": {"draftId": o.draft_id, "receivedAt": drafts[o.draft_id].received_at,
                         "message": drafts[o.draft_id].message} if o.draft_id in drafts else None,
            "lines": [{"id": ln.id, "itemId": ln.item_id, "name": ln.item_name, "unit": ln.unit,
                       "ordered": billing._qty(ln.ordered_qty), "delivered": billing._qty(ln.delivered_qty),
                       "remaining": billing._qty(_remaining(ln)),
                       "short": billing._qty(short.get(ln.id, ZERO) if o.status in OPEN else ZERO),
                       "schemeName": ln.scheme_name,
                       "rate": None if ln.rate is None else f"{Decimal(ln.rate):.2f}",
                       "price": f"{Decimal(ln.rate):.2f}" if ln.rate is not None
                       else f"{billing._rate(None, price.get(ln.item_id, 0)):.2f}"} for ln in lines[o.id]],
            "bills": [{"id": b.id, "billNumber": b.bill_number, "date": b.date, "total": f"{b.total:.2f}"}
                      for b in bills[o.id]],
        })
    return out


def _dto(db: Session, business: Business, order: Order) -> dict:
    return _dtos(db, business, [order])[0]


def _mark_visited(db: Session, order: Order, user: User) -> None:
    """Booking on the beat is the visit: "Visited — ordered", unless the
    salesman already recorded a visit to this shop on this beat that day."""
    seen = db.scalars(select(Visit.id).where(Visit.beat_id == order.beat_id, Visit.customer_id == order.customer_id,
                                             Visit.visited_at.startswith(order.ordered_on))).first()
    if seen is None:
        db.add(Visit(business_id=order.business_id, beat_id=order.beat_id, customer_id=order.customer_id,
                     user_id=user.id, outcome="visited_ordered", visited_at=order.ordered_at,
                     client_id=f"order:{order.id}"))


# ------------------------------------------------------------------ booking

@router.get("/order-items")
def order_items(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    q: str | None = Query(None, max_length=100),
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """The products a salesman can book (staff don't see the catalogue itself):
    name, unit and sale price only — never the purchase price."""
    business, _ = _member(membership)
    from .items import catalogue_page  # the catalogue's own search and paging

    page = catalogue_page(db, business, q, "product", offset, limit)
    # Booking plans across all places. Never expose another driver's van details.
    ids = [i["id"] for i in page["items"] if i["track_stock"]]
    available = stock.saleable_levels(db, business, ids)
    for item in page["items"]:
        item["purchase_price"] = 0
        if item["track_stock"]:
            item["saleable_qty"] = str(sum(available.get(item["id"], {}).values(), ZERO))
    return page


def new_order(db: Session, business: Business, user: User, role: str, *, customer_id: str, beat_id: str | None,
              lines: list, client_id: str | None, ordered_at: str | None, draft_id: str | None = None) -> Order:
    """Check and add a booked order (flushed, not committed): the same lines and
    schemes as a bill, priced on the day it was ordered; no stock moves. Booked
    on the beat, it's that shop's visit; from a WhatsApp draft (W6) it isn't."""
    _owner_rates(role, [ln.rate for ln in lines])
    customer = db.get(Customer, customer_id)
    if customer is None or customer.business_id != business.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer not found")
    if beat_id:
        beat_svc.assert_beat_access(db, business, user, role, beat_id)
        if db.scalars(select(BeatRetailer.id).where(BeatRetailer.beat_id == beat_id,
                                                    BeatRetailer.customer_id == customer.id)).first() is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "This customer isn't on that beat.")
    at = _booked_at(ordered_at)
    day = at[:10]
    c = billing.compute(db, business, day, lines, customer_id=customer.id)  # the bill's checks and schemes
    order = Order(business_id=business.id, customer_id=customer.id, beat_id=beat_id or None,
                  created_by=user.id, ordered_on=day, ordered_at=at, client_id=client_id, draft_id=draft_id)
    db.add(order)
    db.flush()
    for ln in c["lines"]:
        db.add(OrderLine(order_id=order.id, item_id=ln["item_id"], item_name=ln["item"].name, unit=ln["item"].unit,
                         ordered_qty=ln["quantity"], delivered_qty=ZERO,
                         rate=ln["rate"] if ln["rate_changed"] else None,
                         scheme_name=ln["scheme"]["rule"].name if ln["scheme"] else None))
    if order.beat_id and not draft_id:
        _mark_visited(db, order, user)
    return order


@router.post("/orders")
def book_order(
    body: OrderBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Book an order: the same lines and schemes as a bill, priced now, but no
    stock moves. Lines that stock on hand can't cover come back as short. One
    made offline arrives later with its orderedAt (the same client id: once)."""
    business, role = _member(membership)
    client_id = validate_text(body.client_id, "Client ID", 80) if body.client_id else None

    def existing() -> Order | None:
        return db.scalars(select(Order).where(Order.business_id == business.id,
                                              Order.client_id == client_id)).first() if client_id else None

    if (found := existing()) is not None:  # a retry (a lost response): the same order
        return _dto(db, business, found)
    refuse_if_discarded(db, business.id, client_id)  # IM5: discarded by the owner on the phone
    order = new_order(db, business, user, role, customer_id=body.customer_id, beat_id=body.beat_id,
                      lines=body.lines, client_id=client_id, ordered_at=body.ordered_at)
    try:
        db.commit()
    except IntegrityError:  # the same booking raced in twice: keep the first
        db.rollback()
        if (found := existing()) is not None:
            return _dto(db, business, found)
        raise
    return _dto(db, business, order)


# ------------------------------------------------------------------ the queue

@router.get("/orders/queue")
def order_queue(
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Open orders by beat, each beat's shops in visit order, with the item
    totals still to go out per beat and today's fill rate per beat. Staff see
    the orders they booked and those loaded on their van."""
    business, role = membership
    if not (role_can(role, ENTRY_CREATE) or _sees_all(role)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You don't have permission to do that.")
    mine = (lambda o: True) if _sees_all(role) else (lambda o: user.id in (o.created_by, o.van_user_id))
    today = today_iso()
    rows = [o for o in db.scalars(select(Order).where(
        Order.business_id == business.id,
        Order.status.in_(OPEN) | (Order.ordered_on == today)).order_by(Order.ordered_at)) if mine(o)]
    stops = {(r.beat_id, r.customer_id): r.visit_order for r in db.scalars(
        select(BeatRetailer).where(BeatRetailer.beat_id.in_({o.beat_id for o in rows if o.beat_id})))}
    dtos = {d["id"]: d for d in _dtos(db, business, rows)}
    lines = _lines(db, [o.id for o in rows])

    groups: dict[str | None, dict] = {}
    for o in rows:
        g = groups.setdefault(o.beat_id, {"beatId": o.beat_id, "beatName": dtos[o.id]["beatName"], "orders": [],
                                          "_totals": {}, "_ordered": ZERO, "_delivered": ZERO})
        if o.ordered_on == today and (counts := _counts(o, lines[o.id])):
            g["_ordered"] += counts[0]
            g["_delivered"] += counts[1]
        if o.status not in OPEN:
            continue
        g["orders"].append(o)
        for ln in dtos[o.id]["lines"]:
            t = g["_totals"].setdefault(ln["itemId"], {"itemId": ln["itemId"], "name": ln["name"], "unit": ln["unit"],
                                                       "remaining": ZERO, "short": ZERO})
            t["remaining"] += Decimal(ln["remaining"])
            t["short"] += Decimal(ln["short"])
    beats = []
    for g in sorted(groups.values(), key=lambda g: (g["beatId"] is None, (g["beatName"] or "").lower())):
        if not g["orders"] and g["_ordered"] == 0:
            continue
        g["orders"].sort(key=lambda o: (stops.get((o.beat_id, o.customer_id), 10**6), o.ordered_at))
        beats.append({"beatId": g["beatId"], "beatName": g["beatName"],
                      "fillRateToday": _pct(g["_ordered"], g["_delivered"]),
                      "orders": [dtos[o.id] for o in g["orders"]],
                      "totals": [{**t, "remaining": billing._qty(t["remaining"]), "short": billing._qty(t["short"])}
                                 for t in sorted(g["_totals"].values(), key=lambda t: t["name"].lower())]})
    return {"date": today, "beats": beats}


@router.get("/orders/fill-rate")
def fill_rate(
    from_: str | None = Query(None, alias="from"),
    to: str | None = None,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """Delivered ÷ ordered, per beat per day and per salesman per week (weeks
    start on Monday), by the day the order was booked. Default: the last 7 days."""
    business, _ = _member(membership, DATA_VIEW)
    end = validate_date(to) if to else today_iso()
    start = validate_date(from_) if from_ else (Date.fromisoformat(end) - timedelta(days=6)).isoformat()
    if start > end:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The end date can't be before the start date.")
    orders = db.scalars(select(Order).where(Order.business_id == business.id, Order.ordered_on >= start,
                                            Order.ordered_on <= end)).all()
    lines = _lines(db, [o.id for o in orders])
    by_beat: dict[tuple, list[Decimal]] = defaultdict(lambda: [ZERO, ZERO])
    by_man: dict[tuple, list[Decimal]] = defaultdict(lambda: [ZERO, ZERO])
    for o in orders:
        if not (counts := _counts(o, lines[o.id])):
            continue
        day = Date.fromisoformat(o.ordered_on)
        for bucket, key in ((by_beat, (o.beat_id, o.ordered_on)),
                            (by_man, (o.created_by, (day - timedelta(days=day.weekday())).isoformat()))):
            bucket[key][0] += counts[0]
            bucket[key][1] += counts[1]
    beat_names = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.business_id == business.id))}
    people = _names(db, business, [k[0] for k in by_man])
    row = lambda o, d: {"ordered": billing._qty(o), "delivered": billing._qty(d), "fillRate": _pct(o, d)}  # noqa: E731
    return {
        "from": start, "to": end,
        "byBeatDay": [{"beatId": b, "beatName": beat_names.get(b), "date": day, **row(*v)}
                      for (b, day), v in sorted(by_beat.items(), key=lambda kv: (kv[0][1], beat_names.get(kv[0][0]) or ""))],
        "bySalesmanWeek": [{"userId": u, "name": people.get(u, ""), "weekOf": week, **row(*v)}
                           for (u, week), v in sorted(by_man.items(), key=lambda kv: (kv[0][1], people.get(kv[0][0], "")))],
    }


@router.get("/orders/{order_id}")
def get_order(
    order_id: str,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    business, role = membership
    return _dto(db, business, _owned(db, business, user, role, order_id))


# ------------------------------------------------------------------ load, deliver, cancel

@router.post("/orders/{order_id}/load")
def load_order(
    order_id: str,
    body: LoadBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """The owner puts an order on a van (its delivery then takes that van's
    stock), or back on the godown (vanUserId null). No stock moves here: the
    van itself is loaded in Stock."""
    business, role = _member(membership, ENTRY_EDIT)
    order = _owned(db, business, user, role, order_id)
    if order.status not in OPEN:
        raise AppError(409, "order_closed", "This order is already billed, refused or cancelled.")
    if body.van_user_id:
        stock.place(db, business, user, role, "van", body.van_user_id)  # an active team member's van
    order.van_user_id = body.van_user_id or None
    order.loaded_at = now_iso() if body.van_user_id else None
    if order.status in ("booked", "loaded"):
        order.status = "loaded" if body.van_user_id else "booked"
    db.commit()
    return _dto(db, business, order)


@router.post("/orders/{order_id}/rates")
def set_rates(
    order_id: str,
    body: RatesBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """The owner agrees a rate for lines still to be delivered; each delivery's
    bill uses it (marked "rate changed"). The item's price, or none: no rate."""
    business, role = _member(membership, ENTRY_EDIT)
    order = _owned(db, business, user, role, order_id)
    if order.status not in OPEN:
        raise AppError(409, "order_closed", "This order is already billed, refused or cancelled.")
    lines = {ln.item_id: ln for ln in _lines(db, [order.id])[order.id]}
    for x in body.lines:
        ln = lines.get(x.item_id)
        if ln is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That item isn't on this order.")
        item = db.get(Item, ln.item_id)
        price = billing._rate(None, item.sale_price if item else 0)
        rate = billing._rate(x.rate, float(price))
        ln.rate = None if rate == price else rate
    db.commit()
    return _dto(db, business, order)


@router.post("/orders/{order_id}/bill")
def bill_order(
    order_id: str,
    body: DeliverBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Bill some or all of what's left at dispatch: a bill for exactly that,
    from the van it's loaded on or else the godown (the same place rules as any
    bill); the invoice goes with the goods and the driver confirms it at the door
    (W2). Less than ordered is fine: the rest stays on the order, part billed."""
    business, role = _member(membership)
    order = _owned(db, business, user, role, order_id)
    client_id = validate_text(body.client_id, "Client ID", 80)
    done = db.scalars(select(Bill).where(Bill.business_id == business.id, Bill.client_id == client_id)).first()
    if done is not None:  # a retry of a delivery already billed
        if done.order_id != order.id:
            raise HTTPException(status.HTTP_409_CONFLICT, "That delivery was already saved for another order.")
        return {"order": _dto(db, business, order), "bill": billing.bill_dto(db, done)}
    if order.status not in OPEN:
        raise AppError(409, "order_closed", "This order is already billed, refused or cancelled.")
    day = validate_date(body.date) if body.date else today_iso()
    lines = {ln.item_id: ln for ln in _lines(db, [order.id])[order.id]}
    to_bill = []
    for x in body.lines:
        ln = lines.get(x.item_id)
        if ln is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That item isn't on this order.")
        q = stock.quantity(x.quantity, allow_zero=True)
        if q > _remaining(ln):
            raise AppError(422, "order_over_delivered", f"Only {billing._qty(_remaining(ln))} of {ln.item_name} "
                           "is left to deliver on this order.", item=ln.item_name, qty=billing._qty(_remaining(ln)))
        if q > 0:
            ln.delivered_qty = Decimal(ln.delivered_qty) + q
            to_bill.append(SimpleNamespace(item_id=ln.item_id, quantity=q, rate=ln.rate))  # the agreed rate
    if not to_bill:
        raise AppError(422, "order_nothing_delivered", "Enter how much of at least one item was delivered.")
    order.status = "billed" if all(_remaining(ln) == 0 for ln in lines.values()) else "part_billed"
    order.delivered_at = now_iso()
    # The order's changes are in this session: billing.save commits them with the
    # bill, or nothing at all if the bill is refused (stock short, month locked…).
    bill = billing.save(db, business, user, role, customer_id=order.customer_id, day=day,
                        location="van" if order.van_user_id else "godown", van_user_id=order.van_user_id,
                        lines_in=to_bill, client_id=client_id, beat_id=order.beat_id, order_id=order.id,
                        acknowledge_over_limit=body.acknowledge_over_limit)
    return {"order": _dto(db, business, order), "bill": billing.bill_dto(db, bill)}


@router.post("/orders/{order_id}/cancel")
def cancel_order(
    order_id: str,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Nothing more goes out on this order: no bill, no stock change. What was
    already delivered stays billed. Staff can cancel only their own orders
    that haven't been loaded; the owner any open one."""
    business, role = _member(membership)
    order = _owned(db, business, user, role, order_id)
    if order.status not in OPEN:
        raise AppError(409, "order_closed", "This order is already billed, refused or cancelled.")
    if not role_can(role, ENTRY_EDIT) and (order.created_by != user.id or order.status != "booked"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can cancel an order once it's loaded.")
    order.status, order.cancelled_at = "cancelled", now_iso()
    db.commit()
    return _dto(db, business, order)
