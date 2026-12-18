"""Inventory leg of the GST ledger transaction. Never commits or creates a Bill."""
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from . import billing, gst, stock
from .config import settings
from .models import Business, BusinessMember, GstStockLine, Item, LedgerEntry, StockMove, User


def lock(db: Session, business: Business):
    # Take the same lock as invoice numbering *before* retry/remaining-quantity
    # checks. SQLite ignores FOR UPDATE, so acquire its writer lock explicitly.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(Business).where(Business.id == business.id).values(id=business.id))
    else:
        db.execute(select(Business.id).where(Business.id == business.id).with_for_update())


def links(db: Session, entry: LedgerEntry):
    return db.scalars(select(GstStockLine).where(GstStockLine.entry_id == entry.id)
                      .order_by(GstStockLine.item_id, GstStockLine.position)).all()


def _member(db, business, user, role):
    if not db.scalar(select(BusinessMember.id).where(
            BusinessMember.business_id == business.id, BusinessMember.user_id == user.id,
            BusinessMember.status == "active", BusinessMember.role == role)):
        raise HTTPException(403, "Active business membership required.")


def prepare(db, business, user, role, entry, raw, tax, location, van_user_id, form):
    previous = links(db, entry)
    if not settings.gst_stock_enabled:
        if previous:
            raise HTTPException(409, "Stock-linked drafts are paused.")
        return
    if any("scheme" in key.lower() or "discount" in key.lower() or "free" in key.lower()
           for key in form):
        raise HTTPException(422, "Schemes, discounts and free goods are not supported on GST invoices.")
    tracked = []
    for pos, (line, saved) in enumerate(zip(raw, tax["lines"]), 1):
        if set(line) - {"item_id", "amount", "quantity", "rate", "hsn", "uqc"}:
            raise HTTPException(422, "Unsupported GST line fields.")
        if not line.get("item_id"):
            continue
        item = db.scalar(select(Item).where(Item.id == str(line["item_id"]),
                         Item.business_id == business.id).with_for_update()
                         .execution_options(populate_existing=True))
        if not item or item.business_id != business.id:
            raise HTTPException(404, "Item not found")
        if item.type != "product" or not item.track_stock:
            continue
        if location not in ("godown", "van") or (location == "godown" and van_user_id):
            raise HTTPException(422, "Choose a valid stock location for the invoice.")
        where = stock.place(db, business, user, role, location, van_user_id)
        qty = stock.quantity(line["quantity"])
        if gst.uqc_for_unit(item.unit) != saved["gst_uqc"]:
            raise HTTPException(422, "Use the product's base unit on this invoice.")
        tracked.append(GstStockLine(entry_id=entry.id, position=pos, item_id=item.id,
                                    quantity=qty, uqc=saved["gst_uqc"], location=where[0],
                                    van_user_id=where[1]))
    if tracked:
        _member(db, business, user, role)
    if previous and (not tracked or any(
            old.position <= len(raw) and not raw[old.position - 1].get("item_id")
            for old in previous)):
        raise HTTPException(422, "Select the tracked products again before saving this draft.")
    for old in previous:
        db.delete(old)
    db.flush()
    db.add_all(tracked)
    db.flush()


def issue(db: Session, business: Business, user: User, role: str, entry: LedgerEntry):
    lines = links(db, entry)
    if not lines:
        return
    if not settings.gst_stock_enabled:
        raise HTTPException(409, "Stock-linked drafts are paused.")
    _member(db, business, user, role)
    stock.assert_open(db, business, entry.date)
    ids = {line.item_id for line in lines}
    for rule in billing.rules(db, business):
        if (rule.active and rule.valid_from <= entry.date <= rule.valid_to
                and rule.retailer_id in (None, entry.customer_id)
                and (rule.level == "bill" or ids.intersection(rule.item_ids))):
            raise HTTPException(422, "GST billing for items with active schemes is not supported.")
    for line in lines:
        item = stock.stock_item(db, business, line.item_id)
        if gst.uqc_for_unit(item.unit) != line.uqc:
            raise HTTPException(422, "Product unit changed. Review the draft.")
        where = stock.place(db, business, user, role, line.location, line.van_user_id)
        parts = stock.take(db, business, item, where, line.quantity, saleable=True)
        db.add(stock._move(business, item, where, "sale", -line.quantity, entry.date, user,
                           group_id="gst:" + line.id, note=f"GST {entry.invoice_number} line {line.position}",
                           batches=stock.split_json(parts)))
        stock._sync_total(db, business, item)


def restore(db, business, user, entry, day, *, position=None, quantity=None):
    """Return exactly the batches consumed by this line, even after switch-off."""
    lines = links(db, entry)
    if lines:
        _member(db, business, user, "owner")
    for line in lines:
        if position is not None and position != line.position:
            continue
        stock.assert_open(db, business, day)
        if position is None:
            stock.assert_open(db, business, entry.date)
        item = stock.stock_item(db, business, line.item_id)
        if gst.uqc_for_unit(item.unit) != line.uqc:
            raise HTTPException(409, "Restore the original product unit before returning stock.")
        group = "gst:" + line.id
        moves = db.scalars(select(StockMove).where(StockMove.business_id == business.id,
                           StockMove.group_id == group, StockMove.item_id == item.id)).all()
        sold = [m for m in moves if m.quantity < 0]
        back = [m for m in moves if m.quantity > 0]
        if len(sold) != 1 or -sold[0].quantity != line.quantity:
            raise HTTPException(409, "Check the original GST stock movement.")
        remaining = line.quantity - sum((m.quantity for m in back), Decimal(0))
        qty = remaining if position is None else stock.quantity(quantity)
        if qty <= 0 or qty > remaining:
            raise HTTPException(422, "Return exceeds the quantity still outstanding.")
        where = (line.location, line.van_user_id)
        parts = stock.returned_parts(db, sold, back, qty)
        stock.put(db, business, item, where, qty, batches=parts)
        db.add(stock._move(business, item, where, "sale", qty, day, user, group_id=group,
                           note=f"Return GST {entry.invoice_number} line {line.position}",
                           batches=stock.split_json(parts)))
        stock._sync_total(db, business, item)
