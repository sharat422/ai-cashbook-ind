"""Business intelligence — a single morning-summary endpoint powering the
daily digest, profit dashboard, month-over-month trends and a simple cash-flow
forecast. All computed from income / expense / ledger data.
"""

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..allocation import paise
from ..calc import IST
from ..ledger_reporting import collection, overdue_by_customer, sales_paise
from ..database import get_db
from ..deps import require
from ..rbac import DATA_VIEW
from ..models import Business, Customer, Expense, Income, LedgerEntry, in_books

router = APIRouter(tags=["business"])


def _today():
    return datetime.now(IST).date()


def _month_prefix(base, months_back: int) -> str:
    y, m = base.year, base.month - months_back
    while m <= 0:
        m += 12
        y -= 1
    return f"{y:04d}-{m:02d}"


def _pct(cur: float, prev: float):
    if not prev:
        return None
    return round((cur - prev) / prev * 100)


@router.get("/business/summary")
def business_summary(
    business: Business = Depends(require(DATA_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    incomes = db.scalars(
        select(Income).where(Income.business_id == business.id)
    ).all()
    expenses = db.scalars(
        select(Expense).where(Expense.business_id == business.id)
    ).all()
    customers = db.scalars(
        select(Customer).where(Customer.business_id == business.id)
    ).all()
    ledger = db.scalars(
        select(LedgerEntry)
        .join(Customer, LedgerEntry.customer_id == Customer.id)
        .where(Customer.business_id == business.id, in_books())
    ).all()

    today = _today()
    today_s = today.isoformat()
    yday_s = (today - timedelta(days=1)).isoformat()
    d30_s = (today - timedelta(days=30)).isoformat()
    this_month = today_s[:7]
    last_month = _month_prefix(today, 1)

    payments = [e for e in ledger if collection(e)]

    def sales(prefix):
        cash = sum(paise(i.amount) for i in incomes if i.date.startswith(prefix))
        return (cash + sales_paise([e for e in ledger if e.date.startswith(prefix)])) / 100

    # --- Yesterday (#26) ---
    yesterday = {
        "sales": sales(yday_s),
        "collections": sum(paise(p.amount) for p in payments if p.date == yday_s) / 100,
        "expenses": sum(e.amount for e in expenses if e.date == yday_s),
    }

    # --- Receivables (#26) ---
    outstanding = sum(c.outstanding_amount for c in customers if c.outstanding_amount > 0)
    overdue_customers = overdue_by_customer(db, business.id, ledger)
    overdue = sum(amount for amount, _ in overdue_customers.values()) / 100

    # Expected collection today = avg daily collection over the last 30 days.
    pay_30 = sum(p.amount for p in payments if d30_s <= p.date <= today_s)
    expected_today = round(pay_30 / 30, 2)

    # --- This month vs last month (#29 profit, #30 trends) ---
    def m_expense(mp):
        return sum(paise(e.amount) for e in expenses if e.date.startswith(mp)) / 100

    def m_collect(mp):
        return sum(paise(p.amount) for p in payments if p.date.startswith(mp)) / 100

    m_sales, m_exp, m_coll = sales(this_month), m_expense(this_month), m_collect(this_month)
    profit = (paise(m_sales) - paise(m_exp)) / 100
    margin = round(profit / m_sales, 4) if m_sales else 0.0

    lm_sales, lm_exp, lm_coll = sales(last_month), m_expense(last_month), m_collect(last_month)

    trends = {
        "sales_pct": _pct(m_sales, lm_sales),
        "collections_pct": _pct(m_coll, lm_coll),
        "expenses_pct": _pct(m_exp, lm_exp),
    }

    # --- Cash-flow forecast (#31): mean of the last 3 months ---
    prefixes = [_month_prefix(today, i) for i in (0, 1, 2)]
    avg_coll = sum(m_collect(mp) for mp in prefixes) / 3
    avg_exp = sum(m_expense(mp) for mp in prefixes) / 3
    forecast = {
        "expected_collections": round(avg_coll),
        "expected_expenses": round(avg_exp),
        "net": round(avg_coll - avg_exp),
    }

    return {
        "yesterday": yesterday,
        "outstanding": outstanding,
        "overdue": overdue,
        "expected_collection_today": expected_today,
        "customers_need_attention": len(overdue_customers),
        "month": {
            "sales": m_sales,
            "expenses": m_exp,
            "collections": m_coll,
            "profit": profit,
            "margin": margin,
        },
        "trends": trends,
        "forecast": forecast,
    }
