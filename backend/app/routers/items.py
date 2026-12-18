from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import gst, item_import, stock
from ..database import get_db
from ..deps import get_current_membership, require
from ..ledger_import import ImportFileError
from ..rbac import DATA_VIEW, SETTINGS_MANAGE
from ..models import Business, GstStockLine, Item, SchemeItem, StockMove, User
from ..security import get_current_user
from ..serializers import item_dto
from ..validation import _reject
from .imports import _mapping, _read

router = APIRouter(tags=["items"])


class ItemBody(BaseModel):
    name: str
    code: str | None = None  # I1: the business's own item code (optional, one per item)
    type: str = "product"  # product | service
    sale_price: float = 0.0
    purchase_price: float = 0.0
    unit: str | None = None
    hsn_sac: str | None = None
    gst_rate: float = 0.0
    track_stock: bool = False
    # Opening stock (into the godown) when creating; ignored on update — stock
    # then changes only through purchases, sales, transfers and counts.
    stock_qty: float = 0.0
    low_stock_threshold: float | None = None
    perishable: bool = False  # W4: purchases need an expiry date


def _validated(body: ItemBody, db: Session, business: Business, item_id: str | None = None) -> dict:
    if body.sale_price < 0:
        raise _reject("Sale price can't be negative.")
    if body.purchase_price < 0:
        raise _reject("Purchase price can't be negative.")
    gst.clean_rate(body.gst_rate, hsn=body.hsn_sac or "")  # one rate list, in app/gst.py (12%: bricks and tiles)
    values = body.model_dump()
    if body.low_stock_threshold is not None:
        values["low_stock_threshold"] = stock.quantity(body.low_stock_threshold, allow_zero=True)
    if body.stock_qty:
        stock.quantity(body.stock_qty)
    values["code"] = " ".join((body.code or "").split())[:40] or None
    if values["code"]:
        item_import.code_taken(db, business, values["code"], item_id)
    if "code" not in body.model_fields_set:
        values.pop("code")  # an older app doesn't send it: an imported code stays
    return values


def _owned_item(db: Session, business: Business, item_id: str) -> Item:
    item = db.get(Item, item_id)
    if item is None or item.business_id != business.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Item not found"
        )
    return item


@router.get("/items")
def list_items(
    limit: int = Query(20, ge=1, le=100),  # a page, never the whole catalogue
    offset: int = Query(0, ge=0),
    q: str | None = Query(None, max_length=100),
    type: str | None = Query(None, pattern="^(product|service)$"),
    cursor: str | None = None,  # older clients: the offset as a string
    search: str | None = None,  # older clients: same as q
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """A page of the catalogue, by name. `q` searches the name (in whatever
    script it was typed) and the HSN/SAC code, ignoring case."""
    if cursor and cursor.isdigit():
        offset = int(cursor)
    return catalogue_page(db, business, q or search, type, offset, limit)


def catalogue_page(db: Session, business: Business, q: str | None, type: str | None, offset: int, limit: int) -> dict:
    """One page of the catalogue (also what a salesman books from, without costs)."""
    base = select(Item).where(Item.business_id == business.id)
    term = (q or "").strip()
    if term:
        like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        base = base.where(or_(Item.name.ilike(like, escape="\\"), Item.hsn_sac.ilike(like, escape="\\"),
                              Item.code.ilike(like, escape="\\")))
    if type:
        base = base.where(Item.type == type)

    total = db.scalar(select(func.count()).select_from(base.subquery()))
    rows = db.scalars(
        base.order_by(Item.name.asc(), Item.id.asc()).offset(offset).limit(limit + 1)
    ).all()

    has_more = len(rows) > limit
    items = rows[:limit]
    return {
        "items": [item_dto(i) for i in items],
        "next_cursor": str(offset + limit) if has_more else None,
        "total": total,
    }


@router.get("/items/{item_id}")
def get_item(
    item_id: str,
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    return item_dto(_owned_item(db, business, item_id))


@router.post("/items")
def create_item(
    body: ItemBody,
    business: Business = Depends(require(SETTINGS_MANAGE)),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    values = _validated(body, db, business)
    opening = values.pop("stock_qty")
    row = Item(business_id=business.id, stock_qty=0.0, **values)
    db.add(row)
    db.flush()
    if row.type == "product":
        stock.opening(db, business, user, row, opening)
    db.commit()
    db.refresh(row)
    return item_dto(row)


@router.patch("/items/{item_id}")
def update_item(
    item_id: str,
    body: ItemBody,
    business: Business = Depends(require(SETTINGS_MANAGE)),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    # Last write wins, by decision (IM3): items are settings the owner changes rarely,
    # from one phone; a version check would only add conflicts. Beats differ (two
    # owners reorder one beat's shops at once) and carry a version. Don't "fix" this.
    item = _owned_item(db, business, item_id)
    values = _validated(body, db, business, item.id)
    values.pop("stock_qty")  # stock is the move ledger's; see app/stock.py
    if item.stock_qty:
        values["track_stock"] = True
    if (values["type"] != "product" or not values["track_stock"]
            or gst.uqc_for_unit(values["unit"]) != gst.uqc_for_unit(item.unit)):
        if db.query(GstStockLine).filter_by(item_id=item.id).first():
            raise HTTPException(409, "Keep the stock unit and tracking for linked GST invoices.")
    item_import.record_rate_change(db, business, user, item, values["gst_rate"])
    for key, value in values.items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item_dto(item)


@router.delete("/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_item(
    item_id: str,
    business: Business = Depends(require(SETTINGS_MANAGE)),
    db: Session = Depends(get_db),
) -> None:
    item = _owned_item(db, business, item_id)
    if db.query(GstStockLine).filter_by(item_id=item.id).first():
        raise HTTPException(409, "This product is linked to a GST invoice.")
    # Explicit for SQLite, which doesn't enforce the cascade.
    db.query(StockMove).filter(StockMove.item_id == item.id).delete(synchronize_session=False)
    db.query(SchemeItem).filter(SchemeItem.item_id == item.id).delete(synchronize_session=False)
    db.delete(item)
    db.commit()


# ------------------------------------------------------------ I1: import

@router.get("/items/import/template.xlsx")
def import_template(business: Business = Depends(require(SETTINGS_MANAGE))) -> Response:
    """The documented format: one header row (and a sheet on how to fill it)."""
    return Response(item_import.template(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="bolcash_items.xlsx"',
                             "Cache-Control": "no-store"})


@router.post("/items/import/preview")
async def import_preview(
    file: UploadFile = File(...),
    mapping: str | None = Form(None),
    reset_stock: bool = Form(False, alias="resetStock"),
    business: Business = Depends(require(SETTINGS_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    """Dry run: the columns as guessed (or as picked), and each row as new /
    update / unchanged, or why it can't be imported. Never writes anything."""
    data = await _read(file)
    try:
        return item_import.preview_dto(item_import.plan(db, business, data, file.filename or "", _mapping(mapping),
                                                        reset_stock))
    except ImportFileError as err:
        raise HTTPException(422, str(err)) from err


@router.post("/items/import")
async def import_items(
    file: UploadFile = File(...),
    mapping: str | None = Form(None),
    reset_stock: bool = Form(False, alias="resetStock"),
    business: Business = Depends(require(SETTINGS_MANAGE)),
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """The same checks again, then the good rows in one commit; the bad ones come back with their reasons."""
    data = await _read(file)
    try:
        return item_import.run(db, business, user, membership[1], data, file.filename or "", _mapping(mapping),
                               reset_stock)
    except ImportFileError as err:
        raise HTTPException(422, str(err)) from err
