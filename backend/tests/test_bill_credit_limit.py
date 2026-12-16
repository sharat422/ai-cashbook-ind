"""M1: a bill that takes a retailer over their credit limit is refused with the
numbers unless the owner acknowledges it; then it saves, flagged with how far
over. Staff can't acknowledge. The bill preview shows the same numbers first."""

from conftest import today_iso
from helpers import add_customer, add_ledger
from test_orders import _book, _deliver
from test_stock import API, _levels, _team, _transfer


def _limit(client, headers, cid, amount):
    r = client.put(f"{API}/customers/{cid}/credit-limit", headers=headers, json={"creditLimit": amount})
    assert r.status_code == 200, r.text


def _bill(client, headers, cid, item, qty, location="godown", **extra):
    return client.post(f"{API}/bills", headers=headers, json={
        "customerId": cid, "date": today_iso(), "location": location,
        "lines": [{"itemId": item, "quantity": qty}], **extra})


def _owed(client, headers, cid):
    return client.get(f"{API}/customers/{cid}", headers=headers).json()["outstanding_amount"]


def _gupta(client, owner):
    """Limit ₹10,000, owing ₹9,000; Soap at ₹1,000."""
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    _limit(client, owner.headers, cid, 10000)
    add_ledger(client, owner.headers, cid, type="credit", amount=9000, date=today_iso(), client_id=f"owed-{cid}")
    r = client.post(f"{API}/items", headers=owner.headers, json={
        "name": "Soap", "unit": "pcs", "sale_price": 1000, "track_stock": True, "stock_qty": 100})
    assert r.status_code == 200, r.text
    return cid, r.json()["id"]


def test_over_the_limit_is_refused_with_the_numbers_until_the_owner_acknowledges(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    cid, soap = _gupta(client, owner)

    # The bill screen sees it before saving.
    p = client.post(f"{API}/bills/preview", headers=ravi, json={
        "customerId": cid, "date": today_iso(), "location": "van", "lines": [{"itemId": soap, "quantity": "2"}]}).json()
    assert p["credit"] == {"limit": "10000.00", "outstanding": "9000.00", "bill": "2000.00",
                           "remaining": "-1000.00", "overBy": "1000.00"}

    # ₹2,000 without the flag: refused, with the warning; nothing saved.
    r = _bill(client, owner.headers, cid, soap, "2")
    assert r.status_code == 409
    assert r.json()["code"] == "over_credit_limit"
    assert r.json()["params"] == {"name": "Gupta Stores", "over": "₹1,000", "limit": "₹10,000",
                                  "outstanding": "₹9,000", "total": "₹2,000"}
    assert _owed(client, owner.headers, cid) == 9000
    assert _levels(client, owner.headers, soap)["godown"] == "100.000"

    # Staff: refused with the warning, and refused even with the flag.
    assert _transfer(client, owner.headers, soap, 10, ravi_id).status_code == 200  # in stock (M2 checks that first)
    assert _bill(client, ravi, cid, soap, "2", location="van").json()["code"] == "over_credit_limit"
    r = _bill(client, ravi, cid, soap, "2", location="van", acknowledgeOverLimit=True)
    assert (r.status_code, r.json()["code"]) == (403, "over_limit_owner_only")

    # The owner acknowledges: it saves, flagged with how far over.
    r = _bill(client, owner.headers, cid, soap, "2", acknowledgeOverLimit=True, clientId="m1-1")
    assert r.status_code == 200, r.text
    assert (r.json()["total"], r.json()["overLimitBy"]) == ("2000.00", "1000.00")
    assert client.get(f"{API}/bills/{r.json()['id']}", headers=owner.headers).json()["overLimitBy"] == "1000.00"
    assert _owed(client, owner.headers, cid) == 11000
    # A retry of the saved bill is that bill, not a new refusal.
    assert _bill(client, owner.headers, cid, soap, "2", clientId="m1-1").json()["id"] == r.json()["id"]


def test_within_the_limit_or_with_no_limit_nothing_changes(make_user, client):
    owner = make_user()
    cid, soap = _gupta(client, owner)
    r = _bill(client, owner.headers, cid, soap, "1")  # 9,000 + 1,000 = the limit exactly
    assert r.status_code == 200 and r.json()["overLimitBy"] is None
    free = add_customer(client, owner.headers, full_name="No Limit Shop")["id"]
    p = client.post(f"{API}/bills/preview", headers=owner.headers, json={
        "customerId": free, "date": today_iso(), "location": "godown", "lines": [{"itemId": soap, "quantity": "50"}]}).json()
    assert p["credit"] is None
    assert _bill(client, owner.headers, free, soap, "50").json()["overLimitBy"] is None


def test_an_order_delivered_over_the_limit_needs_the_owner_too(make_user, client):
    owner = make_user()
    cid, soap = _gupta(client, owner)
    order = _book(client, owner.headers, cid, [(soap, 3)], key="m1-o").json()
    r = _deliver(client, owner.headers, order["id"], [(soap, 3)], "m1-d1")
    assert (r.status_code, r.json()["code"]) == (409, "over_credit_limit")
    again = client.get(f"{API}/orders/queue", headers=owner.headers).json()
    assert all(o["status"] == "booked" for b in again["beats"] for o in b["orders"])  # nothing delivered
    r = client.post(f"{API}/orders/{order['id']}/bill", headers=owner.headers, json={
        "clientId": "m1-d2", "acknowledgeOverLimit": True, "lines": [{"itemId": soap, "quantity": "3"}]})
    assert r.status_code == 200, r.text
    assert (r.json()["bill"]["overLimitBy"], r.json()["order"]["status"]) == ("2000.00", "billed")
