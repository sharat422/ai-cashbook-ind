"""Stock basics for a distributor: godown and per-salesperson van stock.

Every change is a StockMove (the audit log) plus one atomic change to the
place's StockLevel. Taking stock out is a single conditional UPDATE
(`qty >= n`), so two sales at the same moment can never both take the last
box; a CHECK (qty >= 0) in the database is the backstop. No warehouses/bins
or manufacturing.

Batches and expiry (W4) are an addition, not a second engine: StockLevel stays
the place's total and the only thing the conditional UPDATE guards. A purchase
may carry a batch and expiry (StockBatch: how much of it is at the place);
stock with no batch is simply the level less the batch rows. When stock leaves
(sale, bill, transfer), the soonest-expiring batch goes first (FEFO) and the
split is recorded on the move (StockMove.batches); with no dated batches it's
exactly as before. Expired or damaged stock leaves by its own move, never an edit.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date as Date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .calc import today_iso
from . import corrections
from .discards import refuse_if_discarded
from . import gst
from .errors import AppError
from .models import (Business, BusinessMember, Expense, Item, ItemUnit, PurchaseOrder, PurchaseOrderLine, StockBatch,
                     StockLevel, StockMonthLock, StockMove, Supplier, User, gen_id, supplier_key)
from .rbac import ENTRY_EDIT, role_can

QTY = Decimal("0.001")
ZERO = Decimal("0.000")
TOLERANCE = Decimal("0.02")  # a count within ±2% of system stock "matches"

Place = tuple[str, str | None]  # ("godown", None) | ("van", user_id)
GODOWN: Place = ("godown", None)


def _reject(msg: str, code: int = 422) -> HTTPException:
    return HTTPException(code, msg)


def quantity(value, *, allow_zero: bool = False) -> Decimal:
    """Positive (or ≥0) quantity with at most 3 decimals — never rounded."""
    try:
        q = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise _reject("Enter a quantity.") from None
    if not q.is_finite() or q != q.quantize(QTY) or q < 0 or (q == 0 and not allow_zero):
        raise _reject("Quantity must be more than 0, with up to 3 decimals.")
    if q > Decimal("999999999"):
        raise _reject("Quantity looks too large.")
    return q.quantize(QTY)


def owned_item(db: Session, business: Business, item_id: str) -> Item:
    item = db.get(Item, item_id)
    if item is None or item.business_id != business.id:
        raise _reject("Item not found", status.HTTP_404_NOT_FOUND)
    if item.type != "product":
        raise _reject("Services don't have stock.")
    return item


def stock_item(db: Session, business: Business, item_id: str) -> Item:
    """A product whose stock may move: Track stock must be on. Every movement
    (purchase, sale, van load, count, reversal) comes through here; nothing
    turns tracking on by itself."""
    item = owned_item(db, business, item_id)
    _require_tracked(item)
    return item


def _require_tracked(item: Item) -> None:
    if not item.track_stock:
        raise AppError(422, "stock_not_tracked",
                       f"{item.name} doesn't track stock. Turn on Track stock for it in the Item catalog first.",
                       item=item.name)


def place(db: Session, business: Business, user: User, role: str,
          location: str, van_user_id: str | None) -> Place:
    """Validate a stock place. Staff may only use their own van."""
    if location == "godown":
        if not role_can(role, ENTRY_EDIT):
            raise _reject("Only the owner can change godown stock.", 403)
        return GODOWN
    if location != "van":
        raise _reject("Location must be 'godown' or 'van'.")
    van_user_id = van_user_id or user.id
    if not role_can(role, ENTRY_EDIT) and van_user_id != user.id:
        raise _reject("You can only use your own van.", 403)
    member = db.scalars(select(BusinessMember).where(
        BusinessMember.business_id == business.id, BusinessMember.user_id == van_user_id,
        BusinessMember.status == "active")).first()
    if member is None:
        raise _reject("That salesperson isn't in this business.")
    return ("van", van_user_id)


# ---------------------------------------------------------------- month locks

def assert_open(db: Session, business: Business, day: str) -> None:
    """Refuse any stock entry dated in a locked (counted and confirmed) month."""
    if db.scalars(select(StockMonthLock.id).where(StockMonthLock.business_id == business.id,
                                                  StockMonthLock.month == day[:7],
                                                  StockMonthLock.locked.is_(True))).first():
        raise _reject("Month locked — add it to the open month.")


# ---------------------------------------------------------------- units

def _same_unit(a: str | None, b: str | None) -> bool:
    return (a or "").strip().casefold() == (b or "").strip().casefold()


def units_of(db: Session, item: Item) -> list[ItemUnit]:
    """The item's other units, biggest first."""
    return list(db.scalars(select(ItemUnit).where(ItemUnit.item_id == item.id).order_by(ItemUnit.factor.desc())))


def to_base(db: Session, item: Item, qty: Decimal, unit: str | None) -> tuple[Decimal, str | None]:
    """A quantity in any of the item's units → base units (stock is always
    held in base). Returns (base quantity, the unit if it wasn't the base)."""
    if not unit or _same_unit(unit, item.unit):
        return qty, None
    u = next((x for x in units_of(db, item) if _same_unit(x.unit, unit)), None)
    if u is None:
        raise _reject(f"{item.name} isn't counted in '{unit}'.")
    base = qty * Decimal(u.factor)
    if base != base.quantize(QTY):
        raise _reject("That quantity doesn't come to a whole number of base units.")
    return base.quantize(QTY), u.unit


def breakdown(qty: Decimal, base_unit: str | None, units: list[ItemUnit]) -> str:
    """240 pieces with box = 24 → "10 box"; 210 → "8 box 18 pcs" (biggest
    unit first, the rest in base). Negative or no other units: base only."""
    base = f"{qty.normalize():f} {base_unit or ''}".strip()
    if qty <= 0 or not units:
        return base
    parts, left = [], qty
    for u in units:
        n = (left // Decimal(u.factor))
        if n > 0:
            parts.append(f"{n:f} {u.unit}")
            left -= n * Decimal(u.factor)
    if left > 0 or not parts:
        parts.append(f"{left.normalize():f} {base_unit or ''}".strip())
    return " ".join(parts)


def has_movement(db: Session, item: Item) -> bool:
    """Anything but the opening stock: a purchase, sale, transfer or count."""
    return db.scalars(select(StockMove.id).where(StockMove.item_id == item.id,
                                                 StockMove.kind != "opening")).first() is not None


def set_units(db: Session, item: Item, units: list[tuple[str, Decimal]]) -> list[ItemUnit]:
    """Replace the item's other units — only before it has any movement."""
    if has_movement(db, item):
        raise _reject("This item already has stock movements, so its units are locked. "
                      "Add a new item if the pack size changed.")
    seen = set()
    for name, factor in units:
        if not name.strip() or _same_unit(name, item.unit) or name.strip().casefold() in seen:
            raise _reject("Each unit needs its own name, different from the base unit.")
        if not (Decimal(factor) > 0) or Decimal(factor) != Decimal(factor).quantize(QTY):
            raise _reject("A unit's size must be more than 0, with up to 3 decimals.")
        seen.add(name.strip().casefold())
    db.query(ItemUnit).filter(ItemUnit.item_id == item.id).delete()
    db.add_all(ItemUnit(item_id=item.id, unit=n.strip()[:20], factor=Decimal(f)) for n, f in units)
    db.flush()
    return units_of(db, item)


def levels(db: Session, business: Business, item_ids: list[str] | None = None
           ) -> dict[str, dict[Place, Decimal]]:
    """{item_id: {place: qty}} — current stock per place."""
    q = select(StockLevel).where(StockLevel.business_id == business.id)
    if item_ids is not None:
        q = q.where(StockLevel.item_id.in_(item_ids))
    out: dict[str, dict[Place, Decimal]] = defaultdict(dict)
    for lv in db.scalars(q).all():
        out[lv.item_id][(lv.location, lv.van_key or None)] = Decimal(str(lv.qty)).quantize(QTY)
    return out


def saleable_levels(db: Session, business: Business, item_ids: list[str]) -> dict[str, dict[Place, Decimal]]:
    """Physical quantities minus past-expiry lots, by item and place.

    This is a planning view. Recheck the locked batches in take() at posting.
    """
    available = levels(db, business, item_ids)
    expired = select(StockBatch.item_id, StockBatch.location, StockBatch.van_key, StockBatch.qty).where(
        StockBatch.business_id == business.id, StockBatch.item_id.in_(item_ids),
        StockBatch.qty > 0, StockBatch.expiry != "", StockBatch.expiry < today_iso())
    for item_id, location, van, qty in db.execute(expired):
        key = (location, van or None)
        here = available[item_id]
        here[key] = max(ZERO, here.get(key, ZERO) - Decimal(qty))
    return available


def at(db: Session, business: Business, item: Item, where: Place) -> Decimal:
    return levels(db, business, [item.id]).get(item.id, {}).get(where, ZERO)


def _place_filter(business: Business, item: Item, where: Place):
    return (StockLevel.business_id == business.id, StockLevel.item_id == item.id,
            StockLevel.location == where[0], StockLevel.van_key == (where[1] or ""))


def take(db: Session, business: Business, item: Item, where: Place, q: Decimal,
         batches: list[dict] | None = None, unbatched: bool = False, *, saleable: bool = False) -> list[dict]:
    """Take q out of a place in ONE statement that only succeeds if the stock
    is there. Never read-then-write: that's how two sales oversold.

    Then the batches (W4), which the level's row lock keeps in step: exactly
    `batches` when given (a reversal, a segregation), only stock with no batch
    when `unbatched`, else soonest expiry first. Returns the batch parts taken
    (none for stock with no batch) — what goes on the move."""
    done = db.execute(update(StockLevel).where(*_place_filter(business, item, where), StockLevel.qty >= q)
                      .values(qty=StockLevel.qty - q))
    if done.rowcount != 1:
        raise _short(at(db, business, item, where), item, where)
    return _take_batches(db, business, item, where, q, batches, unbatched, saleable)


def put(db: Session, business: Business, item: Item, where: Place, q: Decimal,
        batches: list[dict] | None = None) -> None:
    """Add q to a place (creating its level row on first use), atomically —
    and to its batches when it has any (the rest is stock with no batch)."""
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(StockLevel).values(id=gen_id(), business_id=business.id, item_id=item.id,
                                     location=where[0], van_key=where[1] or "", qty=q)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["business_id", "item_id", "location", "van_key"],
        set_={"qty": StockLevel.qty + stmt.excluded.qty}))
    for part in batches or []:
        b = insert(StockBatch).values(id=gen_id(), business_id=business.id, item_id=item.id, location=where[0],
                                      van_key=where[1] or "", batch=part["batch"], expiry=part["expiry"] or "",
                                      qty=Decimal(part["qty"]), created_at=datetime.now(timezone.utc).isoformat())
        db.execute(b.on_conflict_do_update(
            index_elements=["business_id", "item_id", "location", "van_key", "batch", "expiry"],
            set_={"qty": StockBatch.qty + b.excluded.qty}))


# ---------------------------------------------------------------- batches (W4)

def _batch_rows(db: Session, business: Business, item: Item, where: Place) -> list[StockBatch]:
    return list(db.scalars(select(StockBatch).where(
        StockBatch.business_id == business.id, StockBatch.item_id == item.id, StockBatch.location == where[0],
        StockBatch.van_key == (where[1] or ""), StockBatch.qty > 0).with_for_update()).all())


def _fefo(rows: list[StockBatch]) -> list[StockBatch]:
    """Soonest expiry first; batches with no expiry after, oldest first."""
    return sorted(rows, key=lambda r: (r.expiry == "", r.expiry, r.created_at or "", r.id))


def _part(r: StockBatch, n: Decimal) -> dict:
    return {"batch": r.batch, "expiry": r.expiry, "qty": n.quantize(QTY)}


def _take_batches(db: Session, business: Business, item: Item, where: Place, q: Decimal,
                  batches: list[dict] | None, unbatched: bool, saleable: bool) -> list[dict]:
    rows = _batch_rows(db, business, item, where)
    if batches is None and not unbatched and not rows:
        return []  # no batches here: exactly as before
    loose = at(db, business, item, where) + q - sum((Decimal(r.qty) for r in rows), ZERO)  # no batch, before this
    if saleable:
        # Compute loose stock BEFORE filtering. Otherwise expired units would
        # silently reappear as loose units. Check today even on offline replay.
        today = today_iso()
        rows = [r for r in rows if not r.expiry or r.expiry >= today]
        have = max(loose, ZERO) + sum((Decimal(r.qty) for r in rows), ZERO)
        if have < q:
            raise _short(have, item, where)
    if batches is not None:  # exactly these batches (a reversal, a segregation)
        taken = []
        for want in batches:
            need = Decimal(want["qty"]).quantize(QTY)
            row = next((r for r in rows if r.batch == want["batch"] and r.expiry == (want["expiry"] or "")), None)
            have = Decimal(row.qty) if row is not None else ZERO
            if have < need:
                raise AppError(422, "stock_short_batch", f"Only {have:f} of {item.name} left in batch "
                               f"{want['batch'] or want['expiry'] or '—'} here.", item=item.name, qty=f"{have:f}",
                               batch=want["batch"] or want["expiry"] or "—")
            row.qty = have - need
            taken.append(_part(row, need))
        rest = q - sum((t["qty"] for t in taken), ZERO)
        if rest > loose:
            raise _short(loose, item, where)
        return taken
    if unbatched:  # only stock with no batch (damaged stock with no batch)
        if loose < q:
            raise _short(max(loose, ZERO), item, where)
        return []
    left, taken = q, []
    ordered = _fefo(rows)
    for r in [r for r in ordered if r.expiry] + [None] + [r for r in ordered if not r.expiry]:
        if left <= 0:
            break
        if r is None:  # stock with no batch goes after the dated batches
            left -= min(max(loose, ZERO), left)
            continue
        n = min(Decimal(r.qty), left)
        r.qty = Decimal(r.qty) - n
        left -= n
        taken.append(_part(r, n))
    return taken


def _fit_batches(db: Session, business: Business, item: Item, where: Place, counted: Decimal) -> list[dict]:
    """After a count, the batches can't hold more than was counted: take the
    difference off, soonest expiry first. Returns what came off."""
    rows = _batch_rows(db, business, item, where)
    over = sum((Decimal(r.qty) for r in rows), ZERO) - counted
    taken = []
    for r in _fefo(rows):
        if over <= 0:
            break
        n = min(Decimal(r.qty), over)
        r.qty = Decimal(r.qty) - n
        over -= n
        taken.append(_part(r, n))
    return taken


def split_json(parts: list[dict]) -> str | None:
    """A batch split as stored on a move (None for stock with no batch)."""
    return json.dumps([{"batch": p["batch"], "expiry": p["expiry"] or None, "qty": f"{Decimal(p['qty']).quantize(QTY):f}"}
                       for p in parts]) if parts else None


def parts_of(m: StockMove) -> list[dict]:
    return [{"batch": p["batch"], "expiry": p.get("expiry") or "", "qty": Decimal(p["qty"])}
            for p in json.loads(m.batches)] if m.batches else []


def returned_parts(db: Session, out: list[StockMove], back: list[StockMove], q: Decimal) -> list[dict]:
    """Goods coming back (a bill's return): into the batches they left from,
    less what earlier returns already put back, soonest expiry first."""
    avail: dict[tuple[str, str], Decimal] = defaultdict(lambda: ZERO)
    for m in out:
        for p in parts_of(m):
            avail[(p["batch"], p["expiry"])] += p["qty"]
    for m in back:
        for p in parts_of(m):
            avail[(p["batch"], p["expiry"])] -= p["qty"]
    left, parts = q, []
    for (batch, expiry), n in sorted(avail.items(), key=lambda kv: (kv[0][1] == "", kv[0][1], kv[0][0])):
        if left <= 0:
            break
        k = min(n, left)
        if k > 0:
            parts.append({"batch": batch, "expiry": expiry, "qty": k.quantize(QTY)})
            left -= k
    return parts


def expired_at(db: Session, business: Business, item_id: str, where: Place, day: str) -> list[dict]:
    """Batches past their expiry at a place: what a count proposes to segregate."""
    rows = db.scalars(select(StockBatch).where(
        StockBatch.business_id == business.id, StockBatch.item_id == item_id, StockBatch.location == where[0],
        StockBatch.van_key == (where[1] or ""), StockBatch.qty > 0, StockBatch.expiry != "",
        StockBatch.expiry < day).order_by(StockBatch.expiry)).all()
    return [{"batch": r.batch, "expiry": r.expiry, "qty": f"{Decimal(r.qty).quantize(QTY):f}"} for r in rows]


def expiry_risk(db: Session, business: Business, day: str, days: int = 30) -> list[dict]:
    """Batches that expire within `days` (or already have), with their value at
    the latest purchase price — the expiry-risk list."""
    until = (Date.fromisoformat(day) + timedelta(days=days)).isoformat()
    rows = db.scalars(select(StockBatch).where(
        StockBatch.business_id == business.id, StockBatch.qty > 0, StockBatch.expiry != "",
        StockBatch.expiry <= until).order_by(StockBatch.expiry, StockBatch.item_id)).all()
    items = {i.id: i for i in db.scalars(select(Item).where(Item.id.in_({r.item_id for r in rows})))} if rows else {}
    out = []
    for r in rows:
        item = items.get(r.item_id)
        qty = Decimal(r.qty).quantize(QTY)
        price = Decimal(str(item.purchase_price or 0)) if item else ZERO
        out.append({"itemId": r.item_id, "name": item.name if item else "", "unit": item.unit if item else None,
                    "batch": r.batch, "expiry": r.expiry, "location": r.location, "vanUserId": r.van_key or None,
                    "qty": f"{qty:f}", "value": f"{(qty * price).quantize(Decimal('0.01')):f}",
                    "expired": r.expiry < day,
                    "daysLeft": (Date.fromisoformat(r.expiry) - Date.fromisoformat(day)).days})
    return out


def set_count(db: Session, business: Business, item: Item, where: Place, counted: Decimal) -> Decimal:
    """Set a place to the physically counted figure; returns what it was. The
    row lock keeps a sale from slipping in between read and write."""
    put(db, business, item, where, ZERO)  # make sure the row exists
    lv = db.scalars(select(StockLevel).where(*_place_filter(business, item, where))
                    .with_for_update()).one()
    db.refresh(lv)
    before = Decimal(str(lv.qty)).quantize(QTY)
    lv.qty = counted
    return before


def _sync_total(db: Session, business: Business, item: Item) -> None:
    db.flush()
    item.stock_qty = float(sum(levels(db, business, [item.id]).get(item.id, {}).values(), ZERO))


def _move(business: Business, item: Item, where: Place, kind: str, qty: Decimal, day: str,
          user: User, **extra) -> StockMove:
    return StockMove(business_id=business.id, item_id=item.id, location=where[0],
                     van_user_id=where[1], kind=kind, quantity=qty, date=day,
                     created_by=user.id, **extra)


def _existing(db: Session, business: Business, client_id: str | None) -> StockMove | None:
    if not client_id:
        return None
    return db.scalars(select(StockMove).where(
        StockMove.business_id == business.id, StockMove.client_id == client_id)).first()


def _save(db: Session, business: Business, items: list[Item], moves: list[StockMove],
          client_id: str | None) -> list[StockMove]:
    """Add the moves (client_id on the first), update totals, commit. A retry
    with the same client_id returns the moves saved the first time."""
    moves[0].client_id = client_id
    db.add_all(moves)
    try:
        for item in items:
            _sync_total(db, business, item)
        db.commit()
    except IntegrityError:
        db.rollback()
        first = _existing(db, business, client_id)
        if first is None:
            raise
        return group(db, first)
    return moves


def group(db: Session, first: StockMove) -> list[StockMove]:
    if first.group_id is None:
        return [first]
    return list(db.scalars(select(StockMove).where(StockMove.group_id == first.group_id)
                           .order_by(StockMove.created_at, StockMove.id)).all())


def _short(have: Decimal, item: Item, where: Place) -> HTTPException:
    godown = where == GODOWN
    return AppError(422, "stock_short_godown" if godown else "stock_short_van",
                    f"Only {have:f} {item.unit or ''} of {item.name} in {'the godown' if godown else 'this van'}."
                    .replace("  ", " "), qty=f"{have:f}", unit=item.unit or "", item=item.name)


# ---------------------------------------------------------------- operations

def purchase_details(supplier: str | None, unit_price, bill_ref: str | None, supplier_gstin: str | None = None,
                     gst_rate=None, gst_amount=None) -> dict:
    """A purchase must say who it was bought from, at what price, on which bill.
    GST is optional: the supplier's GSTIN, and the rate and tax as on their
    bill (both or neither), recorded as billed for the CA's ITC review."""
    name = " ".join((supplier or "").split())
    if not name or len(name) > 200:
        raise _reject("Enter the supplier you bought from.")
    ref = (bill_ref or "").strip()
    if not ref or len(ref) > 40:
        raise _reject("Enter the supplier's bill number (up to 40 characters).")
    try:
        price = Decimal(str(unit_price)).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError, TypeError):
        raise _reject("Enter the purchase price per unit.") from None
    if not price.is_finite() or price < 0 or price > Decimal("10000000"):
        raise _reject("Enter the purchase price per unit.")
    out = {"supplier": name, "unit_price": price, "bill_ref": ref,
           "supplier_gstin": gst.clean_gstin(supplier_gstin)}
    if (gst_rate in (None, "")) != (gst_amount in (None, "")):
        raise _reject("Enter both the GST rate and the GST amount from the supplier's bill, or neither.")
    if gst_rate not in (None, ""):
        try:
            rate = Decimal(str(gst_rate)).quantize(Decimal("0.01"))
            tax = Decimal(str(gst_amount)).quantize(Decimal("0.01"))
        except (InvalidOperation, ValueError, TypeError):
            raise _reject("Enter the GST rate and amount as numbers.") from None
        # As billed: any rate the supplier charged, not only the ones Bolcash sells at.
        if not (0 <= rate <= 40) or not (0 <= tax <= Decimal("100000000")):
            raise _reject("Enter the GST rate (0–40%) and the GST amount from the supplier's bill.")
        out.update(gst_rate=rate, gst_amount=tax)
    return out


def supplier_for(db: Session, business: Business, *, supplier_id: str | None, name: str | None,
                 gstin: str | None = None) -> Supplier:
    """The supplier picked from the list, or the one with this name (same
    spelling), or a new one added to the list."""
    if supplier_id:
        s = db.get(Supplier, supplier_id)
        if s is None or s.business_id != business.id:
            raise _reject("Supplier not found", status.HTTP_404_NOT_FOUND)
        return s
    clean = " ".join((name or "").split())
    if not clean or len(clean) > 200:
        raise _reject("Enter the supplier you bought from.")
    s = db.scalars(select(Supplier).where(Supplier.business_id == business.id,
                                          Supplier.name_key == supplier_key(clean))).first()
    if s is None:
        s = Supplier(business_id=business.id, name=clean, name_key=supplier_key(clean), gstin=gstin)
        db.add(s)
        db.flush()
    elif gstin and not s.gstin:
        s.gstin = gstin
    return s


PURCHASES = "Purchases"  # the expense category a purchase is booked under


def purchase_expense(business: Business, move: StockMove, item: Item, day: str,
                     client_id: str | None) -> Expense:
    """The purchase as an expense: quantity × price per unit, plus the GST on
    the supplier's bill — what left the business."""
    # The price is per the unit it was bought in (₹ per box when bought in boxes).
    qty, unit = ((move.entered_qty, move.entered_unit) if move.entered_qty is not None
                 else (move.quantity, item.unit or ""))
    total = (qty * move.unit_price + (move.gst_amount or 0)).quantize(Decimal("0.01"))
    return Expense(business_id=business.id, amount=float(total), category=PURCHASES, vendor=move.supplier,
                   date=day, purchase_id=move.id,
                   client_id=f"purchase:{client_id}"[:80] if client_id else None,
                   notes=f"{qty.normalize():f} {unit} × {item.name} @ ₹{move.unit_price:.2f}, bill {move.bill_ref}".replace("  ", " "))


# ---------------------------------------------------------------- purchase orders (W5)

def _on_order(db: Session, business: Business, po_id: str, item: Item, q: Decimal
              ) -> tuple[PurchaseOrder, PurchaseOrderLine]:
    """The open purchase order line a receipt counts against (locked): the
    item must be on it and no more than is still to come."""
    po = db.get(PurchaseOrder, po_id)
    if po is None or po.business_id != business.id:
        raise _reject("Purchase order not found", status.HTTP_404_NOT_FOUND)
    if po.status in ("received", "cancelled"):
        raise AppError(409, "po_closed", f"{po.number} is already received or cancelled.", number=po.number)
    line = db.scalars(select(PurchaseOrderLine).where(PurchaseOrderLine.order_id == po.id,
                                                      PurchaseOrderLine.item_id == item.id).with_for_update()).first()
    if line is None:
        raise _reject(f"{item.name} isn't on {po.number}.")
    left = Decimal(line.ordered_qty) - Decimal(line.received_qty)
    if q > left:
        raise AppError(422, "po_over_received", f"Only {left.quantize(QTY):f} of {item.name} is still to come on {po.number}.",
                       qty=f"{left.quantize(QTY):f}", item=item.name, number=po.number)
    return po, line


def po_status(db: Session, po: PurchaseOrder) -> None:
    """ordered → part_received → received, from the lines (a cancelled order stays cancelled)."""
    if po.status == "cancelled":
        return
    db.flush()
    lines = db.scalars(select(PurchaseOrderLine).where(PurchaseOrderLine.order_id == po.id)).all()
    if lines and all(Decimal(ln.received_qty) >= Decimal(ln.ordered_qty) for ln in lines):
        po.status = "received"
    elif any(Decimal(ln.received_qty) > 0 for ln in lines):
        po.status = "part_received"
    else:
        po.status = "ordered"


def record(db: Session, business: Business, user: User, role: str, *, kind: str,
           item_id: str, qty, location: str, van_user_id: str | None, day: str,
           client_id: str | None, note: str | None, purchase: dict | None = None,
           unit: str | None = None, batch: str | None = None, expiry: str | None = None,
           purchase_order_id: str | None = None) -> list[StockMove]:
    """A purchase (into the godown, with supplier, price and bill; a batch and
    expiry when given — the expiry is required for a perishable item) or a sale
    (out of the godown or a van, soonest-expiring batch first). A purchase may
    be received against a purchase order (W5): from its supplier, counted off
    what's still to come, in the same commit; without one it's exactly as before."""
    if (first := _existing(db, business, client_id)) is not None:
        return group(db, first)
    refuse_if_discarded(db, business.id, client_id)  # IM5: discarded by the owner on the phone
    assert_open(db, business, day)
    item = stock_item(db, business, item_id)
    entered = quantity(qty)
    q, entered_unit = to_base(db, item, entered, unit)  # stock is held in base units
    extra: dict = {"entered_unit": entered_unit, "entered_qty": entered if entered_unit else None}
    on_order: tuple[PurchaseOrder, PurchaseOrderLine] | None = None
    if kind == "purchase":
        if location != "godown":
            raise _reject("Purchases go into the godown; transfer to a van after.")
        where = place(db, business, user, role, "godown", None)
        purchase = dict(purchase or {})
        on_order = _on_order(db, business, purchase_order_id, item, q) if purchase_order_id else None
        if on_order:  # the order's supplier is the purchase's
            purchase["supplier_id"] = on_order[0].supplier_id
            extra["purchase_order_id"] = on_order[0].id
        supplier_id = purchase.pop("supplier_id", None)
        if supplier_id:  # picked from the list: its name is the one on record
            purchase["supplier"] = supplier_for(db, business, supplier_id=supplier_id, name=None).name
        extra |= purchase_details(**purchase)
        sup = supplier_for(db, business, supplier_id=supplier_id, name=extra["supplier"],
                           gstin=extra.get("supplier_gstin"))
        extra.update(supplier=sup.name, supplier_id=sup.id)
        # The latest price paid, per base unit.
        item.purchase_price = float(extra["unit_price"] * entered / q) if q else float(extra["unit_price"])
        signed = q
    elif kind == "sale":
        where = place(db, business, user, role, location, van_user_id)
        signed = -q
    else:
        raise _reject("Kind must be 'purchase' or 'sale'.")
    if signed > 0:
        label, exp = " ".join((batch or "").split()), (expiry or "").strip()
        if len(label) > 60:
            raise _reject("A batch number is up to 60 characters.")
        if exp:
            try:
                Date.fromisoformat(exp)
            except ValueError:
                raise _reject("Enter the expiry date as YYYY-MM-DD.") from None
            if exp < day:
                raise AppError(422, "expiry_passed", f"That expiry date ({exp}) is before the purchase date.", date=exp)
        elif item.perishable:
            raise AppError(422, "expiry_required", f"{item.name} is perishable: enter its expiry date.", item=item.name)
        parts = [{"batch": label, "expiry": exp, "qty": q}] if (label or exp) else []
        put(db, business, item, where, q, batches=parts)
        if kind == "purchase" and on_order:
            po, line = on_order
            line.received_qty = Decimal(line.received_qty) + q
            po_status(db, po)
    else:
        parts = take(db, business, item, where, abs(signed), saleable=True)
    move = _move(business, item, where, kind, signed, day, user, note=note, batches=split_json(parts), **extra)
    if kind == "purchase":
        # The expense goes in the same transaction as the stock: both or neither.
        move.id = gen_id()
        db.add(purchase_expense(business, move, item, day, client_id))
    return _save(db, business, [item], [move], client_id)


def reverse(db: Session, business: Business, user: User, role: str, move_id: str, day: str) -> list[StockMove]:
    """Undo a stock entry with a mirror entry (same item and place, opposite
    quantity, reverses_id = the original); the original stays in history,
    marked reversed. A transfer is reversed as a pair, so total stock never
    moves. Not reversible: counts (a new count corrects a count), reversal
    rows, and anything already reversed. Taking stock back out is the same
    conditional UPDATE as a sale: refused if it's no longer there. A sale's
    credit entry is left as it is; a purchase's expense is deleted with it
    (logged), the only way that expense goes: it can't be edited or deleted
    on its own (routers/expenses.py)."""
    first = db.get(StockMove, move_id)
    if first is None or first.business_id != business.id:
        raise _reject("Stock entry not found", status.HTTP_404_NOT_FOUND)
    if (first.group_id or "").startswith("gst:"):
        raise _reject("Reverse this movement through its GST invoice or credit note.")
    if first.kind == "count":
        raise _reject("A count can't be reversed; record a new count instead.")
    if first.reverses_id is not None:
        raise _reject("This entry is itself a reversal.")
    rows = group(db, first) if first.kind == "transfer" else [first]
    assert_open(db, business, first.date)  # the entry's own month
    assert_open(db, business, day)         # and the reversal's
    if any(m.reversed_at for m in rows):
        raise _reject("This entry has already been reversed.")
    item = stock_item(db, business, first.item_id)
    for m in rows:  # staff only on their own van; only the owner touches the godown
        place(db, business, user, role, m.location, m.van_user_id)
    stamp = datetime.now(timezone.utc).isoformat()
    # Mark the originals first, conditionally: of two reversals at once, one wins.
    done = db.execute(update(StockMove).where(StockMove.id.in_([m.id for m in rows]),
                                              StockMove.reversed_at.is_(None))
                      .values(reversed_at=stamp, reversed_by=user.id))
    if done.rowcount != len(rows):
        db.rollback()
        raise _reject("This entry has already been reversed.")
    gid = gen_id() if len(rows) > 1 else None
    mirrors = []
    # Take out first (the part that can fail), then put back.
    for m in sorted(rows, key=lambda m: m.quantity > 0, reverse=True):
        where = (m.location, m.van_user_id)
        q = Decimal(str(m.quantity))
        parts = parts_of(m)  # the same batches it moved (W4)
        if q > 0:
            take(db, business, item, where, q, batches=parts or None)
        else:
            put(db, business, item, where, abs(q), batches=parts)
        mirrors.append(_move(business, item, where, m.kind, -q, day, user, group_id=gid, batches=split_json(parts),
                             reverses_id=m.id, note=f"Reversal of {m.kind} on {m.date}"))
        if m.kind == "purchase" and m.purchase_order_id:  # W5: back on the order, still to come
            po = db.get(PurchaseOrder, m.purchase_order_id)
            line = db.scalars(select(PurchaseOrderLine).where(PurchaseOrderLine.order_id == m.purchase_order_id,
                                                              PurchaseOrderLine.item_id == m.item_id)).first()
            if po is not None and line is not None:
                line.received_qty = max(Decimal(line.received_qty) - q, ZERO)
                po_status(db, po)
        if m.kind == "purchase":
            for expense in db.scalars(select(Expense).where(Expense.purchase_id == m.id)).all():
                corrections.delete(db, business, user, expense, why=f", with the reversal of its stock purchase on {day}")
    return _save(db, business, [item], mirrors, None)


def transfer(db: Session, business: Business, user: User, role: str, *, item_id: str, qty,
             van_user_id: str | None = None, day: str, client_id: str | None, note: str | None,
             from_location: str = "godown", from_van_user_id: str | None = None,
             to_location: str = "van", unit: str | None = None) -> list[StockMove]:
    """Move stock between places: godown → van (a load), van → godown (a
    return) or van → van. Two moves sharing a group_id; total stock never
    changes. The source only gives what it has (one conditional UPDATE, as
    for a sale); staff can move only out of their own van. `van_user_id` is
    the destination van."""
    if (first := _existing(db, business, client_id)) is not None:
        return group(db, first)
    refuse_if_discarded(db, business.id, client_id)  # IM5: discarded by the owner on the phone
    assert_open(db, business, day)
    item = stock_item(db, business, item_id)
    entered = quantity(qty)
    q, entered_unit = to_base(db, item, entered, unit)
    src = place(db, business, user, role, from_location, from_van_user_id)
    # The destination is any active van or the godown: staff may return stock
    # to the godown or hand it to a colleague; it's the source that's theirs.
    if to_location == "van" and not van_user_id:
        raise _reject("Pick the van to move the stock to.")
    dst = place(db, business, user, "owner", to_location, van_user_id)
    if src == dst:
        raise _reject("Pick a different place to move the stock to.")
    # Never load expired goods onto a van. A return to the godown can
    # bring expired goods back for segregation without changing their lot.
    parts = take(db, business, item, src, q, saleable=to_location == "van")
    put(db, business, item, dst, q, batches=parts)
    gid = gen_id()
    shown = {"entered_unit": entered_unit, "entered_qty": entered if entered_unit else None,
             "batches": split_json(parts)}
    moves = [_move(business, item, src, "transfer", -q, day, user, group_id=gid, note=note, **shown),
             _move(business, item, dst, "transfer", q, day, user, group_id=gid, note=note, **shown)]
    return _save(db, business, [item], moves, client_id)


def count(db: Session, business: Business, user: User, role: str, *, location: str,
          van_user_id: str | None, day: str, lines: list[tuple[str, object]],
          client_id: str | None) -> list[dict]:
    """Physical count of one place: one 'count' move per item, quantity =
    counted − system (0 when it matched), so the log shows every count."""
    if not role_can(role, ENTRY_EDIT):
        raise _reject("Only the owner can enter a stock count.", 403)
    if (first := _existing(db, business, client_id)) is None:
        assert_open(db, business, day)
        if not lines:
            raise _reject("Count at least one item.")
        if len({i for i, _ in lines}) != len(lines):
            raise _reject("Each item can be counted once per count.")
        where = place(db, business, user, role, location, van_user_id)
        items = [stock_item(db, business, i) for i, _ in lines]
        gid = gen_id()
        moves = []
        for item, (_, counted) in zip(items, lines):
            c = quantity(counted, allow_zero=True)
            system = set_count(db, business, item, where, c)
            off = _fit_batches(db, business, item, where, c)  # batches can't hold more than was counted
            moves.append(_move(business, item, where, "count", c - system, day, user,
                               group_id=gid, counted=c, note="stock count", batches=split_json(off)))
        moves = _save(db, business, items, moves, client_id)
    else:
        moves = group(db, first)
        where = (moves[0].location, moves[0].van_user_id)
    # A count that finds expired stock proposes taking it out (segregate).
    return [count_line(m) | {"expired": expired_at(db, business, m.item_id, where, day)} for m in moves]


def segregate(db: Session, business: Business, user: User, role: str, *, item_id: str, qty, location: str,
              van_user_id: str | None, batch: str | None, expiry: str | None, reason: str, day: str,
              client_id: str | None, note: str | None) -> list[StockMove]:
    """Take expired or damaged stock out of what can be sold: its own move
    (kind expired / damaged), from that batch, or from stock with no batch.
    Never an edit; reversible like any move. The same place rules as a sale."""
    if (first := _existing(db, business, client_id)) is not None:
        return group(db, first)
    refuse_if_discarded(db, business.id, client_id)
    if reason not in ("expired", "damaged"):
        raise _reject("Say whether it's expired or damaged.")
    assert_open(db, business, day)
    item = stock_item(db, business, item_id)
    q = quantity(qty)
    where = place(db, business, user, role, location, van_user_id)
    label, exp = " ".join((batch or "").split()), (expiry or "").strip()
    parts = (take(db, business, item, where, q, batches=[{"batch": label, "expiry": exp, "qty": q}])
             if (label or exp) else take(db, business, item, where, q, unbatched=True))
    move = _move(business, item, where, reason, -q, day, user, batches=split_json(parts),
                 note=note or ("expired stock taken out" if reason == "expired" else "damaged stock taken out"))
    return _save(db, business, [item], [move], client_id)


def count_line(m: StockMove) -> dict:
    """Result of one counted item, read back from its move."""
    counted = Decimal(m.counted).quantize(QTY)
    diff = Decimal(m.quantity).quantize(QTY)
    system = counted - diff
    pct = None if system == 0 else (diff / system * 100).quantize(Decimal("0.01"))
    within = diff == 0 if system == 0 else abs(diff) <= abs(system) * TOLERANCE
    return {"itemId": m.item_id, "system": f"{system:f}", "counted": f"{counted:f}",
            "difference": f"{diff:f}", "differencePct": None if pct is None else f"{pct:f}",
            "withinTolerance": within}


def opening(db: Session, business: Business, user: User | None, item: Item, qty: float) -> None:
    """Opening stock entered on the item form goes into the godown."""
    if qty:
        _require_tracked(item)
        db.flush()  # the item row must exist before its stock level
        put(db, business, item, GODOWN, quantity(qty))
        db.add(StockMove(business_id=business.id, item_id=item.id, location="godown",
                         kind="opening", quantity=quantity(qty), date=item.created_at[:10],
                         created_by=user.id if user else None, note="opening stock"))
        _sync_total(db, business, item)
