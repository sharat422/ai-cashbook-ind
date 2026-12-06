"""M2: a bill with short lines is refused naming every short item — ordered,
in stock, short by — before anything moves. "Bill the available quantities"
saves the bill for what's there and books the shortfall as an order (W1)."""

from conftest import today_iso
from helpers import add_customer
from test_schemes import _scheme
from test_stock import API, _item, _levels, _team, _transfer


def _bill(client, headers, cid, lines, key=None, **extra):
    return client.post(f"{API}/bills", headers=headers, json={
        "customerId": cid, "date": today_iso(), "location": "van", "clientId": key,
        "lines": [{"itemId": i, "quantity": q} for i, q in lines], **extra})


def _van(client, make_user):
    """Ravi's van: Soap 10, Oil 2."""
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    soap = _item(client, owner.headers, name="Soap", opening=20, unit="pcs")
    oil = _item(client, owner.headers, name="Oil", opening=20, unit="ltr")
    assert _transfer(client, owner.headers, soap, 10, ravi_id).status_code == 200
    assert _transfer(client, owner.headers, oil, 2, ravi_id).status_code == 200
    return owner, ravi_id, ravi, cid, soap, oil


def _orders(client, headers):
    return [o for b in client.get(f"{API}/orders/queue", headers=headers).json()["beats"] for o in b["orders"]]


def test_two_lines_one_short_by_3_names_the_item_and_the_shortfall(make_user, client):
    owner, ravi_id, ravi, cid, soap, oil = _van(client, make_user)
    r = _bill(client, ravi, cid, [(soap, "4"), (oil, "5")])
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "stock_short_lines"
    assert body["params"]["items"] == "Oil"
    assert body["params"]["lines"] == [{"itemId": oil, "name": "Oil", "unit": "ltr", "ordered": "5.000",
                                        "available": "2.000", "short": "3.000"}]
    assert body["detail"] == "Not enough stock — Oil: ordered 5, in stock 2, short by 3 ltr."
    # Nothing moved.
    assert (_levels(client, owner.headers, soap)["vans"], _levels(client, owner.headers, oil)["vans"]) == (
        {ravi_id: "10.000"}, {ravi_id: "2.000"})

    # Both short: both named, in one response, in the bill's order.
    r = _bill(client, ravi, cid, [(soap, "12"), (oil, "5")])
    assert [(s["name"], s["short"]) for s in r.json()["params"]["lines"]] == [("Soap", "2.000"), ("Oil", "3.000")]


def test_bill_the_available_quantities_bills_what_is_there_and_books_the_rest(make_user, client):
    owner, ravi_id, ravi, cid, soap, oil = _van(client, make_user)
    r = _bill(client, ravi, cid, [(soap, "4"), (oil, "5")], key="m2-1", billAvailable=True)
    assert r.status_code == 200, r.text
    bill = r.json()
    assert [(ln["name"], ln["quantity"]) for ln in bill["lines"]] == [("Soap", "4.000"), ("Oil", "2.000")]
    assert _levels(client, owner.headers, oil)["vans"].get(ravi_id, "0.000") == "0.000"
    assert _levels(client, owner.headers, soap)["vans"] == {ravi_id: "6.000"}
    # The shortfall waits as an order for Gupta Stores in the godown's queue.
    [order] = _orders(client, owner.headers)
    assert (order["customerId"], order["status"]) == (cid, "booked")
    assert [(ln["name"], ln["ordered"]) for ln in order["lines"]] == [("Oil", "3.000")]
    # A retry is that bill — no second bill, no second order.
    assert _bill(client, ravi, cid, [(soap, "4"), (oil, "5")], key="m2-1", billAvailable=True).json()["id"] == bill["id"]
    assert len(_orders(client, owner.headers)) == 1

    # A bill that's all in stock saves exactly as before, with no order.
    r = _bill(client, ravi, cid, [(soap, "1")], key="m2-2", billAvailable=True)
    assert r.status_code == 200 and len(_orders(client, owner.headers)) == 1


def test_free_goods_count_towards_what_is_short(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, name="Soap", opening=21, unit="pcs")
    assert _scheme(client, owner.headers, "Soap 10+1", [soap], buyQty=10, freeQty=1).status_code == 200
    cid = add_customer(client, owner.headers)["id"]
    r = client.post(f"{API}/bills", headers=owner.headers, json={
        "customerId": cid, "date": today_iso(), "location": "godown", "lines": [{"itemId": soap, "quantity": "20"}]})
    assert r.json()["params"]["lines"][0] | {"itemId": ""} == {
        "itemId": "", "name": "Soap", "unit": "pcs", "ordered": "22.000", "available": "21.000", "short": "1.000"}
    r = client.post(f"{API}/bills", headers=owner.headers, json={
        "customerId": cid, "date": today_iso(), "location": "godown", "billAvailable": True,
        "lines": [{"itemId": soap, "quantity": "20"}]})
    assert r.status_code == 200, r.text
    assert r.json()["lines"][0]["quantity"] == "19.000"  # + 1 free = 20 of the 21
    assert _levels(client, owner.headers, soap)["godown"] == "1.000"
