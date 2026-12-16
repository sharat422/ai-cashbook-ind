"""Smoke test of a salesman's day, end to end through the API: van loaded, a bill on
the beat, a part payment in cash and by UPI, a promise to pay the rest, and the day
closed with the counted cash matching (difference 0.00). Fictional data only."""

from datetime import date, timedelta

from conftest import today_iso
from helpers import add_customer, add_ledger
from test_beats import _beat, _visit
from test_stock import API, _team, _transfer


def test_bill_part_payment_cash_and_upi_promise_then_daily_close_reconciles(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    shop = add_customer(client, owner.headers, full_name="Demo Kirana Store")["id"]
    beat = _beat(client, owner, "Sample Market Road", user_id=ravi_id, customers=[shop])["id"]
    soap = client.post(f"{API}/items", headers=owner.headers, json={
        "name": "Sample Soap", "unit": "pcs", "sale_price": 100, "track_stock": True, "stock_qty": 50}).json()["id"]
    assert _transfer(client, owner.headers, soap, 20, ravi_id, "smoke-load").status_code == 200

    # The salesman bills ₹1,500 from his van on the beat.
    r = client.post(f"{API}/bills", headers=ravi, json={"customerId": shop, "date": today_iso(), "location": "van",
                                                        "beatId": beat, "lines": [{"itemId": soap, "quantity": 15}]})
    assert r.status_code == 200, r.text
    # Part payment: ₹500 cash + ₹300 UPI; a promise for the ₹700 left, tomorrow.
    add_ledger(client, ravi, shop, type="payment", amount=500, date=today_iso(), client_id="smoke-cash",
               payment_method="cash", beat_id=beat)
    add_ledger(client, ravi, shop, type="payment", amount=300, date=today_iso(), client_id="smoke-upi",
               payment_method="upi", reference_number="412300000777", beat_id=beat)
    assert client.get(f"{API}/customers/{shop}", headers=owner.headers).json()["outstanding_amount"] == 700
    tomorrow = (date.fromisoformat(today_iso()) + timedelta(days=1)).isoformat()
    v = _visit(client, ravi, beat, shop, "smoke-visit", promiseDate=tomorrow, promiseAmount=700)
    assert v.status_code == 200, v.text
    [day] = client.get(f"{API}/beats/today", headers=ravi).json()
    assert next(x for x in day["retailers"] if x["customer_id"] == shop)["promise"] == {
        "date": tomorrow, "amount": 700, "remaining": 700}

    # Daily close: the server's figures; the counted cash matches, so it reconciles.
    figures = client.get(f"{API}/daily-close", headers=ravi, params={"beat_id": beat, "date": today_iso()}).json()
    assert (figures["cashInHand"], figures["upiClaimed"], figures["creditGiven"], figures["creditCollected"]) == (
        "500.00", "300.00", "1500.00", "800.00")
    r = client.post(f"{API}/daily-close", headers=ravi, json={"beat_id": beat, "date": today_iso(), "cash_counted": "500"})
    assert r.status_code == 200, r.text
    close = r.json()["close"]
    assert (close["status"], close["cashExpected"], close["cashCounted"], close["difference"]) == (
        "closed", "500.00", "500.00", "0.00")
    assert (close["upiTotal"], close["creditGiven"], close["creditCollected"]) == ("300.00", "1500.00", "800.00")
