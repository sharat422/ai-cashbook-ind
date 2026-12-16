"""Reorder suggestions and purchase orders (W5). A purchase order is what the
owner ordered from one supplier; the stock arrives as ordinary purchases
(POST /stock/moves with purchaseOrderId), each counted off what's still to
come. A purchase without one is exactly as before."""

from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import replenish, stock
from ..calc import today_iso
from ..database import get_db
from ..deps import get_current_membership, require
from ..errors import AppError
from ..models import Business, PurchaseOrder, PurchaseOrderLine, StockMove, User, now_iso
from ..rbac import DATA_VIEW, ENTRY_EDIT, role_can
from ..security import get_current_user
from ..validation import validate_notes, validate_text

router = APIRouter(tags=["purchase-orders"])

OPEN = ("ordered", "part_received")


class CoverBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    cover_days: int | None = Field(default=None, alias="coverDays", ge=1, le=365)  # None: back to the default


class PoLineBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    item_id: str = Field(alias="itemId")
    quantity: str | float
    unit_price: str | float | None = Field(default=None, alias="unitPrice")


class PoBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    client_id: str | None = Field(default=None, alias="clientId", max_length=80)
    supplier_id: str | None = Field(default=None, alias="supplierId", max_length=40)
    supplier: str | None = Field(default=None, max_length=200)
    note: str | None = None
    lines: list[PoLineBody] = Field(min_length=1, max_length=200)


def _owner(membership: tuple[Business, str]) -> tuple[Business, str]:
    if not role_can(membership[1], ENTRY_EDIT):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can do that.")
    return membership


def _q(x) -> str:
    return f"{Decimal(x).quantize(stock.QTY):f}"


def _dto(db: Session, po: PurchaseOrder) -> dict:
    lines = db.scalars(select(PurchaseOrderLine).where(PurchaseOrderLine.order_id == po.id)
                       .order_by(PurchaseOrderLine.item_name)).all()
    receipts = db.scalars(select(StockMove).where(StockMove.purchase_order_id == po.id, StockMove.kind == "purchase",
                                                  StockMove.reverses_id.is_(None)).order_by(StockMove.created_at)).all()
    return {
        "id": po.id, "number": po.number, "status": po.status, "supplierId": po.supplier_id,
        "supplierName": po.supplier_name, "orderedOn": po.ordered_on, "note": po.note, "cancelledAt": po.cancelled_at,
        "lines": [{"itemId": ln.item_id, "name": ln.item_name, "unit": ln.unit, "ordered": _q(ln.ordered_qty),
                   "received": _q(ln.received_qty), "outstanding": _q(Decimal(ln.ordered_qty) - Decimal(ln.received_qty)),
                   "unitPrice": None if ln.unit_price is None else f"{Decimal(ln.unit_price):.2f}"} for ln in lines],
        "receipts": [{"moveId": m.id, "date": m.date, "itemId": m.item_id, "quantity": _q(m.quantity),
                      "billRef": m.bill_ref, "reversed": m.reversed_at is not None} for m in receipts],
    }


def _owned(db: Session, business: Business, po_id: str) -> PurchaseOrder:
    po = db.get(PurchaseOrder, po_id)
    if po is None or po.business_id != business.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Purchase order not found")
    return po


@router.get("/purchase-orders/suggestions")
def reorder_suggestions(
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """What to order per item, with the maths (offtake 14 / 28 days, stock, on
    order, cover days) — and the slow movers, never suggested."""
    return replenish.suggestions(db, business, today_iso())


@router.put("/items/{item_id}/cover-days")
def set_cover_days(
    item_id: str,
    body: CoverBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """The owner's days of sales to keep in stock for an item (None: the default 21)."""
    business, _ = _owner(membership)
    item = stock.owned_item(db, business, item_id)
    item.cover_days = body.cover_days
    db.commit()
    return {"itemId": item.id, "coverDays": item.cover_days or replenish.DEFAULT_COVER,
            "coverIsDefault": item.cover_days is None}


@router.post("/purchase-orders")
def create_po(
    body: PoBody,
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """A purchase order to one supplier from the confirmed suggestions (or any
    items): ordered, awaiting delivery. No stock moves until it arrives."""
    business, _ = _owner(membership)
    client_id = validate_text(body.client_id, "Client ID", 80) if body.client_id else None

    def existing() -> PurchaseOrder | None:
        return db.scalars(select(PurchaseOrder).where(PurchaseOrder.business_id == business.id,
                                                      PurchaseOrder.client_id == client_id)).first() if client_id else None

    if (found := existing()) is not None:
        return _dto(db, found)
    if len({ln.item_id for ln in body.lines}) != len(body.lines):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Each item can be on an order once.")
    supplier = stock.supplier_for(db, business, supplier_id=body.supplier_id, name=body.supplier)
    note = (body.note or "").strip() or None
    validate_notes(note, 500)
    lines = []
    for ln in body.lines:
        item = stock.stock_item(db, business, ln.item_id)
        price = None
        if ln.unit_price not in (None, ""):
            try:
                price = Decimal(str(ln.unit_price)).quantize(Decimal("0.01"))
            except Exception:  # noqa: BLE001 — any bad number is the same answer
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter the price per unit.") from None
            if price < 0:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter the price per unit.")
        lines.append((item, stock.quantity(ln.quantity), price))
    for attempt in range(3):  # PO numbers are per business, one after another
        n = db.scalar(select(func.count()).select_from(PurchaseOrder).where(PurchaseOrder.business_id == business.id))
        po = PurchaseOrder(business_id=business.id, number=f"PO-{n + 1 + attempt}", supplier_id=supplier.id,
                           supplier_name=supplier.name, ordered_on=today_iso(), note=note, created_by=user.id,
                           client_id=client_id)
        db.add(po)
        db.flush()
        for item, qty, price in lines:
            db.add(PurchaseOrderLine(order_id=po.id, item_id=item.id, item_name=item.name, unit=item.unit,
                                     ordered_qty=qty, received_qty=Decimal("0"), unit_price=price))
        try:
            db.commit()
            return _dto(db, po)
        except IntegrityError:
            db.rollback()
            if (found := existing()) is not None:
                return _dto(db, found)
            supplier = stock.supplier_for(db, business, supplier_id=body.supplier_id, name=body.supplier)
    raise HTTPException(status.HTTP_409_CONFLICT, "Couldn't number the order. Please try again.")


@router.get("/purchase-orders")
def list_pos(
    which: str = Query("open", alias="status", pattern="^(open|all)$"),
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> list[dict]:
    q = select(PurchaseOrder).where(PurchaseOrder.business_id == business.id)
    if which == "open":
        q = q.where(PurchaseOrder.status.in_(OPEN))
    rows = db.scalars(q.order_by(PurchaseOrder.created_at.desc()).limit(200)).all()
    return [_dto(db, po) for po in rows]


@router.get("/purchase-orders/{po_id}")
def get_po(po_id: str, business: Business = Depends(require(DATA_VIEW)), db: Session = Depends(get_db)) -> dict:
    return _dto(db, _owned(db, business, po_id))


@router.post("/purchase-orders/{po_id}/cancel")
def cancel_po(
    po_id: str,
    membership: tuple[Business, str] = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> dict:
    """Nothing more is expected on this order. What already arrived stays in stock."""
    business, _ = _owner(membership)
    po = _owned(db, business, po_id)
    if po.status not in OPEN:
        raise AppError(409, "po_closed", f"{po.number} is already received or cancelled.", number=po.number)
    po.status, po.cancelled_at = "cancelled", now_iso()
    db.commit()
    return _dto(db, po)
