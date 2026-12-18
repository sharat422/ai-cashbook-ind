"""Reorder suggestions (W5): what to order from the supplier, from what the
retailers actually took (secondary offtake), what's in stock, what's already
on order, and how many days of sales the owner wants to keep in hand.

  offtake       net sales over the last 14 and 28 days — the stock moves of
                kind 'sale': bills (free goods included) and direct / van
                sales, less returns
  daily         the higher of the two daily averages (a recent pick-up isn't missed)
  need          daily × cover days (the item's own, else 21)
  suggested     need − stock (godown + vans) − on order, rounded up, never below 0

An item with no sales in 28 days is never suggested: it's a slow mover,
listed with the stock value it ties up."""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import stock
from .models import Business, Item, PurchaseOrder, PurchaseOrderLine, StockMove

DEFAULT_COVER = 21
ZERO = Decimal("0")


def _q(x: Decimal) -> str:
    return f"{Decimal(x).quantize(stock.QTY):f}"


def on_order(db: Session, business: Business) -> dict[str, Decimal]:
    """{item_id: still to come} across open purchase orders."""
    out: dict[str, Decimal] = defaultdict(lambda: ZERO)
    rows = db.execute(select(PurchaseOrderLine.item_id, PurchaseOrderLine.ordered_qty, PurchaseOrderLine.received_qty)
                      .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.order_id)
                      .where(PurchaseOrder.business_id == business.id,
                             PurchaseOrder.status.in_(("ordered", "part_received")))).all()
    for item_id, ordered, received in rows:
        out[item_id] += Decimal(ordered) - Decimal(received)
    return out


def suggestions(db: Session, business: Business, day: str) -> dict:
    since28 = (date.fromisoformat(day) - timedelta(days=27)).isoformat()
    since14 = (date.fromisoformat(day) - timedelta(days=13)).isoformat()
    items = db.scalars(select(Item).where(Item.business_id == business.id, Item.type == "product",
                                          Item.track_stock.is_(True)).order_by(Item.name)).all()
    sold14: dict[str, Decimal] = defaultdict(lambda: ZERO)
    sold28: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for item_id, d, qty in db.execute(select(StockMove.item_id, StockMove.date, StockMove.quantity).where(
            StockMove.business_id == business.id, StockMove.kind == "sale",
            StockMove.date >= since28, StockMove.date <= day)).all():
        out = -Decimal(qty)  # a sale is negative; a return or reversal positive
        sold28[item_id] += out
        if d >= since14:
            sold14[item_id] += out
    levels = stock.saleable_levels(db, business, [i.id for i in items])
    coming = on_order(db, business)

    suggest, slow = [], []
    for item in items:
        in_stock = sum(levels.get(item.id, {}).values(), stock.ZERO)
        s14, s28 = max(sold14[item.id], ZERO), max(sold28[item.id], ZERO)
        if s28 <= 0:
            if in_stock > 0:  # blocked capital: never ordered more of
                price = Decimal(str(item.purchase_price or 0))
                slow.append({"itemId": item.id, "name": item.name, "unit": item.unit, "stock": _q(in_stock),
                             "value": f"{(in_stock * price).quantize(Decimal('0.01')):f}", "suggested": _q(ZERO)})
            continue
        daily14, daily28 = s14 / 14, s28 / 28
        daily = max(daily14, daily28)
        cover = item.cover_days or DEFAULT_COVER
        need = daily * cover
        suggested = max(math.ceil(need - in_stock - coming[item.id]), 0)
        suggest.append({
            "itemId": item.id, "name": item.name, "unit": item.unit,
            "sold14": _q(s14), "sold28": _q(s28), "daily14": _q(daily14), "daily28": _q(daily28), "daily": _q(daily),
            "coverDays": cover, "coverIsDefault": item.cover_days is None, "need": _q(need),
            "stock": _q(in_stock), "onOrder": _q(coming[item.id]), "suggested": _q(Decimal(suggested)),
            "purchasePrice": f"{Decimal(str(item.purchase_price or 0)):.2f}",
        })
    suggest.sort(key=lambda r: (-Decimal(r["suggested"]), r["name"].lower()))
    slow.sort(key=lambda r: (-Decimal(r["value"]), r["name"].lower()))
    return {"date": day, "defaultCover": DEFAULT_COVER, "items": suggest, "slowMovers": slow}
