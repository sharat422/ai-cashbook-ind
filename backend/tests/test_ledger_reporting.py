"""Cross-screen invariants for the distributor pilot."""

from conftest import days_ago_iso, today_iso
from helpers import add_customer, add_ledger
from test_bill_cancel import _cancel
from test_credit_notes import _note
from test_gst import _gst_owner, _sale
from test_schemes import API, _bill, _item


def _read(client, h, path, **params):
    r = client.get(f"{API}/{path}", headers=h, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _today(client, h, path):
    return _read(client, h, path, **{"from": today_iso(), "to": today_iso()})


def test_same_day_cancel_is_not_a_receipt_or_profit(user, client):
    h = user.headers
    cid = add_customer(client, h)["id"]
    soap = _item(client, h, "Soap", price=25)
    bill = _bill(client, h, cid, [(soap, 28)]).json()
    assert _cancel(client, h, bill["id"]).status_code == 200
    k = _today(client, h, "khata/summary")
    assert k["today_collections"] == k["trend"][0]["collected"] == k["total_receivable"] == 0
    assert _read(client, h, "customer-insights")["paid_this_month"] == []
    assert _today(client, h, "reports/summary")["profit"] == 0
    m = _read(client, h, "business/summary")["month"]
    assert m["collections"] == m["sales"] == m["profit"] == 0
    assert _read(client, h, "daily-close", date=today_iso())["creditCollected"] == "0.00"


def test_partial_return_and_real_payment_have_different_effects(user, client):
    h = user.headers
    cid = add_customer(client, h)["id"]
    oil = _item(client, h, "Oil", price=100)
    soap = _item(client, h, "Soap", price=25)
    bill = _bill(client, h, cid, [(soap, 20), (oil, 2)]).json()
    assert _cancel(client, h, bill["id"], [oil]).status_code == 200
    add_ledger(client, h, cid, type="payment", amount="100.50", payment_method="cash",
               date=today_iso(), client_id="actual-receipt")
    k = _today(client, h, "khata/summary")
    assert (k["today_collections"], k["total_receivable"]) == (100.50, 399.50)
    assert _today(client, h, "reports/summary")["profit"] == 500
    assert _read(client, h, "business/summary")["month"]["collections"] == 100.50


def test_credit_note_reduces_sales_on_note_date_not_invoice_date(make_user, client):
    h = _gst_owner(make_user, client).headers
    cid = add_customer(client, h)["id"]
    day = days_ago_iso(1)
    inv = _sale(client, h, cid, "invoice", amount=1000, date=day).json()
    assert _note(client, h, inv["id"], "note", 100).status_code == 200
    assert _today(client, h, "khata/summary")["today_collections"] == 0
    assert _today(client, h, "reports/summary")["credit_sales"] == -118
    assert _read(client, h, "reports/summary", **{"from": day, "to": day})["credit_sales"] == 1180
    assert _read(client, h, "reports/summary", **{"from": day, "to": today_iso()})["profit"] == 1062


def test_paid_at_sale_is_revenue_but_not_a_debt_collection(make_user, client):
    h = _gst_owner(make_user, client).headers
    cid = add_customer(client, h)["id"]
    assert _sale(client, h, cid, "cash", amount=1000, paid_now="true").status_code == 200
    k = _today(client, h, "khata/summary")
    assert k["today_collections"] == k["trend"][0]["billed"] == 0
    assert _today(client, h, "reports/summary")["income_total"] == 1180


def test_overdue_uses_only_open_amount_past_thirty_days(user, client):
    h = user.headers
    cid = add_customer(client, h)["id"]
    for age, value in [(45, 1000), (30, 2000), (1, 3000)]:
        add_ledger(client, h, cid, type="credit", amount=value, date=days_ago_iso(age), client_id=f"b{age}")
    add_ledger(client, h, cid, type="payment", amount="200.50", date=today_iso(), client_id="p")
    k = _today(client, h, "khata/summary")
    assert k["total_receivable"] == 5799.5
    assert k["overdue_amount"] == k["top_defaulters"][0]["amount"] == 799.5
    assert k["top_defaulters"][0]["days_overdue"] == 15
    assert _read(client, h, "business/summary")["overdue"] == 799.5
    assert _read(client, h, "customer-insights")["overdue"][0]["days_overdue"] == 15
