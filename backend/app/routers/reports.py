from collections import defaultdict

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from decimal import Decimal

from .. import adherence, stock
from .. import gst_reports as gr
from ..allocation import paise
from ..calc import today_iso
from ..ledger_reporting import sales_paise
from ..database import get_db
from ..deps import require
from ..rbac import REPORTS_VIEW
from ..models import Business, Customer, Expense, Income, LedgerEntry, in_books
from ..validation import validate_date

router = APIRouter(tags=["reports"])


# Sales on credit (khata entries) show as their own income category.
CREDIT_SALES = "Credit sales"


def _by_category(rows: list[tuple[str, float]], total: float) -> list[dict]:
    buckets: dict[str, float] = defaultdict(float)
    for category, amount in rows:
        buckets[category] += amount
    return [
        {"category": cat, "amount": amt, "share": (amt / total) if total else 0.0}
        for cat, amt in sorted(buckets.items(), key=lambda kv: kv[1], reverse=True)
    ]


@router.get("/reports/summary")
def report_summary(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """Profit & Loss + category breakdowns for a date range [from, to].

    Income = income entries + sales on credit (khata), at invoice value with
    GST, less returns and credit notes on their posting date. An income entry
    is only ever typed in by hand, never written for a khata entry, and money
    collected on the khata is not income (it pays a sale already counted).

    Dates are inclusive ISO strings (YYYY-MM-DD); lexical comparison is valid
    for that format.
    """
    incomes = [
        i
        for i in db.scalars(
            select(Income).where(Income.business_id == business.id)
        ).all()
        if from_ <= i.date <= to
    ]
    expenses = [
        e
        for e in db.scalars(
            select(Expense).where(Expense.business_id == business.id)
        ).all()
        if from_ <= e.date <= to
    ]

    ledger = db.scalars(select(LedgerEntry).join(Customer, Customer.id == LedgerEntry.customer_id)
                        .where(Customer.business_id == business.id, in_books(),
                               LedgerEntry.date >= from_, LedgerEntry.date <= to)).all()
    net_credit = sales_paise(ledger)
    cash = sum(paise(i.amount) for i in incomes)
    expenses_paise = sum(paise(e.amount) for e in expenses)
    income_rows = [(i.category, i.amount) for i in incomes]
    if net_credit:
        income_rows.append((CREDIT_SALES, net_credit / 100))

    income_total = (cash + net_credit) / 100
    expense_total = expenses_paise / 100

    return {
        "from": from_,
        "to": to,
        "income_total": income_total,
        # The split: sales on khata and income entries ("cash sales"); they add up to income_total.
        "credit_sales": net_credit / 100,
        "cash_sales": cash / 100,
        "expense_total": expense_total,
        "profit": (cash + net_credit - expenses_paise) / 100,
        "income_count": len(incomes) + sum(e.type == "credit" for e in ledger),
        "expense_count": len(expenses),
        "income_by_category": _by_category(income_rows, income_total),
        "expense_by_category": _by_category([(e.category, e.amount) for e in expenses], expense_total),
        # W4: stock expiring in the next 30 days (or already expired) — today's stock, whatever the range.
        "expiry_risk": _expiry_risk(db, business),
    }


def _expiry_risk(db: Session, business: Business) -> dict:
    rows = stock.expiry_risk(db, business, today_iso(), 30)
    return {"batches": len(rows), "expired": sum(1 for r in rows if r["expired"]),
            "value": f"{sum((Decimal(r['value']) for r in rows), Decimal('0')):.2f}"}


# ------------------------------------------------ GST-ready exports for the CA
# Working files for the CA. Bolcash does not file returns or create e-invoices.

def _period(from_: str, to: str) -> tuple[str, str]:
    start, end = validate_date(from_), validate_date(to)
    if start > end:
        raise HTTPException(422, "The start date is after the end date.")
    return start, end


def _file(data: bytes, media_type: str, name: str) -> StreamingResponse:
    return StreamingResponse(
        iter([data]), media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.get("/reports/gst-summary")
def gst_summary(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """Counts and totals of the GST invoices in the period (what the files hold)."""
    start, end = _period(from_, to)
    return {"from": start, "to": end,
            "rate_changes": len(gr.rate_changes(db, business, start, end)),
            **gr.summary(gr.invoices(db, business, start, end))}


@router.get("/reports/gstr1.xlsx")
def gstr1(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    start, end = _period(from_, to)
    data = gr.gstr1_xlsx(gr.invoices(db, business, start, end),
                         gr.rate_changes(db, business, start, end),
                         gr.credit_notes(db, business, start, end),
                         gr.documents(db, business, start, end))
    return _file(data, gr.XLSX, f"GSTR1_ready_{start}_{end}.xlsx")


@router.get("/reports/gstr3b-summary.xlsx")
def gstr3b(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    start, end = _period(from_, to)
    data = gr.gstr3b_xlsx(gr.invoices(db, business, start, end), start, end,
                          gr.credit_notes(db, business, start, end),
                          gr.itc_rows(gr.purchases_with_gst(db, business, start, end), business, None))
    return _file(data, gr.XLSX, f"GSTR3B_summary_{start}_{end}.xlsx")


@router.get("/reports/itc-review.xlsx")
def itc_review(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """Purchases with GST in the period, for the CA (review only, never a claim)."""
    start, end = _period(from_, to)
    rows = gr.itc_rows(gr.purchases_with_gst(db, business, start, end), business, None)
    return _file(gr.itc_review_xlsx(rows, start, end, False), gr.XLSX, f"ITC_review_{start}_{end}.xlsx")


@router.post("/reports/itc-review.xlsx")
async def itc_review_against_2b(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    gstr2b: UploadFile = File(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """The same sheet, each purchase marked matched / not in 2B against the
    GSTR-2B file uploaded (supplier GSTIN + bill number). A report only:
    nothing is claimed or saved."""
    start, end = _period(from_, to)
    data = await gstr2b.read(5 * 1024 * 1024 + 1)
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(413, "The file is larger than 5 MB.")
    try:
        in_2b = gr.gstr2b_bills(data, gstr2b.filename or "")
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    rows = gr.itc_rows(gr.purchases_with_gst(db, business, start, end), business, in_2b)
    return _file(gr.itc_review_xlsx(rows, start, end, True), gr.XLSX, f"ITC_review_{start}_{end}.xlsx")


@router.get("/reports/tally-export.xlsx")
def tally_xlsx(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    start, end = _period(from_, to)
    data = gr.tally_xlsx(gr.invoices(db, business, start, end))
    return _file(data, gr.XLSX, f"Tally_sales_{start}_{end}.xlsx")


@router.get("/reports/tally-export.csv")
def tally_csv(
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    start, end = _period(from_, to)
    data = gr.tally_csv(gr.invoices(db, business, start, end))
    return _file(data, gr.CSV, f"Tally_sales_{start}_{end}.csv")


# --- W3: beat adherence, productive calls and strike rate --------------------

def _adherence(db: Session, business: Business, week: str | None) -> dict:
    return adherence.report(db, business, validate_date(week) if week else today_iso())


@router.get("/reports/beat-adherence")
def beat_adherence(
    week: str | None = Query(None, alias="weekOf"),  # any day in the week; default this week
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> dict:
    """Per salesman, this week vs last week: visited ÷ planned, ordered ÷ visited,
    ordered ÷ planned — from the visits and the beats' shop lists."""
    return _adherence(db, business, week)


@router.get("/reports/beat-adherence.xlsx")
def beat_adherence_xlsx(
    week: str | None = Query(None, alias="weekOf"),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    r = _adherence(db, business, week)
    return _file(adherence.render_xlsx(business, r), gr.XLSX, f"Beat_adherence_{r['thisWeek']['from']}.xlsx")


@router.get("/reports/beat-adherence.pdf")
def beat_adherence_pdf(
    week: str | None = Query(None, alias="weekOf"),
    business: Business = Depends(require(REPORTS_VIEW)),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    r = _adherence(db, business, week)
    return _file(adherence.render_pdf(business, r), "application/pdf", f"Beat_adherence_{r['thisWeek']['from']}.pdf")
