from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..calc import today_iso
from ..database import get_db
from ..deps import require
from ..rbac import DATA_VIEW, ENTRY_EDIT
from .. import beats, reconciliation
from ..models import DailyClose, OrderLine, User
from ..security import get_current_user
from .orders import _shortages
from ..models import Business, Expense, Income

router = APIRouter(tags=["dashboard"])


@router.get("/dashboard/attention")
def attention(
    business: Business = Depends(require(ENTRY_EDIT)),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Count actionable records once, using the destination screens' rules."""
    matching = reconciliation.suggest(db, business)
    exceptions = reconciliation.exceptions(db, business, matching=matching)
    candidates = [s["collection"] for s in matching[0]] + exceptions["collections"] + exceptions["missingUtr"]
    upi = {c["id"] for c in candidates if (c["mode"] or "").lower() == "upi"}
    short = [key for key, qty in _shortages(db, business).items() if qty > 0]
    orders = set(db.scalars(select(OrderLine.order_id).where(OrderLine.id.in_(short)))) if short else set()
    closed = set(db.scalars(select(DailyClose.beat_id).where(
        DailyClose.business_id == business.id, DailyClose.date == today_iso(), DailyClose.status == "closed")))
    outstanding = [b.id for b in beats.get_today_beats(db, business, user, "owner") if b.id not in closed]
    return {"upi": len(upi), "shortOrders": len(orders), "openBeats": outstanding}


@router.get("/dashboard/summary")
def dashboard_summary(
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    incomes = db.scalars(
        select(Income).where(Income.business_id == business.id)
    ).all()
    expenses = db.scalars(
        select(Expense).where(Expense.business_id == business.id)
    ).all()

    today = today_iso()
    month_prefix = today[:7]  # YYYY-MM

    today_income = sum(i.amount for i in incomes if i.date == today)
    today_expense = sum(e.amount for e in expenses if e.date == today)
    month_revenue = sum(i.amount for i in incomes if i.date.startswith(month_prefix))
    month_expense = sum(e.amount for e in expenses if e.date.startswith(month_prefix))
    # Future-dated rows (created before the server rejected them) haven't
    # happened yet, so they don't count toward cash on hand.
    cash_balance = sum(i.amount for i in incomes if i.date <= today) - sum(
        e.amount for e in expenses if e.date <= today
    )

    return {
        "today_income": today_income,
        "today_expense": today_expense,
        "cash_balance": cash_balance,
        "month_revenue": month_revenue,
        "month_expense": month_expense,
        "as_of": datetime.now(timezone.utc).isoformat(),
    }
