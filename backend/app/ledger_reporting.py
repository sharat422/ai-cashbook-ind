"""Reporting rules for ledger entries that have already passed in_books()."""

from collections import defaultdict

from sqlalchemy.orm import Session

from . import allocation
from .calc import NOT_MONEY, OVERDUE_DAYS, days_since
from .models import LedgerEntry


def adjustment(e: LedgerEntry) -> bool:
    # payment_method is encrypted. Compare the decrypted value in Python.
    return e.type == "payment" and (e.payment_method or "").lower() in NOT_MONEY


def collection(e: LedgerEntry) -> bool:
    """Cash sales settle immediately. Only subsequent receipts count as collections."""
    return e.type == "payment" and not e.paid_entry_id and not adjustment(e)


def sales_paise(entries: list[LedgerEntry]) -> int:
    """Recognise each sale once, then deduct returns on the adjustment date."""
    return sum(allocation.paise(e.amount) if e.type == "credit" else -allocation.paise(e.amount)
               for e in entries if e.type == "credit" or adjustment(e))


def overdue_by_customer(db: Session, business_id: str, entries: list[LedgerEntry]) -> dict[str, tuple[int, int]]:
    """Overdue paise and days past the existing 30-day window, from open bills."""
    groups = defaultdict(list)
    for e in entries:
        groups[e.customer_id].append(e)
    links = allocation.links(db, business_id)
    result = {}
    for cid, rows in groups.items():
        total = oldest = 0
        for bill in allocation.view(rows, links).bills:
            late = days_since(bill.entry.date) - OVERDUE_DAYS
            if late > 0 and bill.left > 0:
                total += bill.left
                oldest = max(oldest, late)
        if total:
            result[cid] = (total, oldest)
    return result
