from collections import defaultdict

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from .. import allocation
from ..database import get_db
from ..deps import require
from ..rbac import DATA_VIEW
from ..models import Beat, Business, Customer, Expense, Income, Item, LedgerEntry, booked
from .customers import _with_bills

router = APIRouter(tags=["restore"])


@router.get("/restore/summary")
def restore_summary(
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """Counts of what's stored in the cloud for the caller's business.

    The app calls this right after login on a fresh install to decide whether to
    offer a "Restore your data" step, and after a restore to check the phone got
    it all. It's intentionally cheap (COUNTs only, no rows).
    """
    def count(model, *where):
        return db.scalar(select(func.count()).select_from(model).where(*where)) or 0

    incomes = count(Income, Income.business_id == business.id)
    expenses = count(Expense, Expense.business_id == business.id)
    customers = count(Customer, Customer.business_id == business.id)
    ledger_entries = db.scalar(
        select(func.count()).select_from(LedgerEntry)
        .join(Customer, LedgerEntry.customer_id == Customer.id)
        .where(Customer.business_id == business.id)
    ) or 0
    # What the offline snapshot also holds: the Stock screen's items and the live beats.
    stock_items = count(Item, Item.business_id == business.id, Item.type == "product", Item.track_stock.is_(True))
    beats = count(Beat, Beat.business_id == business.id, Beat.deleted_at.is_(None))

    return {
        "incomes": incomes,
        "expenses": expenses,
        "customers": customers,
        "ledger_entries": ledger_entries,
        "stock_items": stock_items,
        "beats": beats,
        # Unified transaction feed = income + expense entries.
        "transactions": incomes + expenses,
        # Convenience: is there anything worth restoring at all?
        "total": incomes + expenses + customers + ledger_entries,
    }


@router.get("/restore/ledger")
def restore_ledger(
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """Every customer's khata at once, for the phone's offline copy: for each
    customer exactly what GET /customers/{id}/ledger returns (newest first, a
    payment with the bills it paid), from one query instead of one per customer."""
    rows = db.scalars(
        select(LedgerEntry).join(Customer, LedgerEntry.customer_id == Customer.id)
        .where(Customer.business_id == business.id)
        .options(selectinload(LedgerEntry.gst_lines))
        .order_by(LedgerEntry.date.desc(), LedgerEntry.created_at.desc())
    ).all()
    by_customer: dict[str, list[LedgerEntry]] = defaultdict(list)
    for e in rows:
        by_customer[e.customer_id].append(e)
    links = allocation.links(db, business.id)
    out = {}
    for cid, entries in by_customer.items():
        v = allocation.view([e for e in entries if booked(e)], links)
        out[cid] = [_with_bills(v, e) for e in entries]
    return {"ledgers": out}
