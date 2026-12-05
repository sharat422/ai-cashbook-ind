"""W1: orders booked on the beat (no stock taken), worked from the godown's
queue, delivered later — each delivery a bill through the normal bill path —
with the fill rate (delivered ÷ ordered) computed by the server."""

from conftest import today_iso
from helpers import add_customer
from test_beats import _beat
from test_schemes import _scheme
from test_stock import API, _item, _levels, _move, _team, _transfer


def _book(client, headers, cid, lines, beat=None, key=None):
    return client.post(f"{API}/orders", headers=headers, json={
        "customerId": cid, "beatId": beat, "clientId": key,
        "lines": [{"itemId": i, "quantity": q} for i, q in lines]})


def _deliver(client, headers, order_id, lines, key):
    return client.post(f"{API}/orders/{order_id}/bill", headers=headers, json={
        "clientId": key, "lines": [{"itemId": i, "quantity": q} for i, q in lines]})


def _line(order, item_id):
    return next(ln for ln in order["lines"] if ln["itemId"] == item_id)


def test_book_10_with_6_in_stock_deliver_6_then_the_last_4_after_a_purchase(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=6)
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]

    r = _book(client, owner.headers, cid, [(soap, 10)], key="o-1")
    assert r.status_code == 200, r.text
    order = r.json()
    assert order["status"] == "booked" and order["bills"] == []
    assert (_line(order, soap)["ordered"], _line(order, soap)["short"]) == ("10.000", "4.000")
    assert _levels(client, owner.headers, soap)["godown"] == "6.000"  # booking takes no stock

    r = _deliver(client, owner.headers, order["id"], [(soap, 6)], "d-1")
    assert r.status_code == 200, r.text
    order, bill = r.json()["order"], r.json()["bill"]
    assert [ln["quantity"] for ln in bill["lines"]] == ["6.000"] and bill["total"] == "600.00"
    assert _levels(client, owner.headers, soap)["godown"] == "0.000"
    assert (order["status"], order["fillRate"]) == ("part_billed", "60")
    assert (_line(order, soap)["delivered"], _line(order, soap)["remaining"]) == ("6.000", "4.000")
    assert _line(order, soap)["short"] == "4.000"  # nothing left in stock for the rest
    ledger = client.get(f"{API}/customers/{cid}/ledger", headers=owner.headers).json()
    assert any(e.get("invoice_number") == bill["billNumber"] and e["amount"] == 600 for e in ledger)

    assert _move(client, owner.headers, soap, "purchase", 4).status_code == 200
    r = _deliver(client, owner.headers, order["id"], [(soap, 4)], "d-2")
    assert r.status_code == 200, r.text
    order = r.json()["order"]
    assert (order["status"], order["fillRate"]) == ("billed", "100")
    assert [b["total"] for b in order["bills"]] == ["600.00", "400.00"]  # one bill per delivery
    assert _levels(client, owner.headers, soap)["godown"] == "0.000"


def test_cancel_a_booked_order_no_bill_no_stock_change(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=6)
    cid = add_customer(client, owner.headers)["id"]
    order = _book(client, owner.headers, cid, [(soap, 3)]).json()
    r = client.post(f"{API}/orders/{order['id']}/cancel", headers=owner.headers)
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["bills"]) == ("cancelled", [])
    assert _levels(client, owner.headers, soap)["godown"] == "6.000"
    # Closed: it can't be delivered or cancelled again, and it isn't on the queue.
    assert _deliver(client, owner.headers, order["id"], [(soap, 1)], "late").json()["code"] == "order_closed"
    assert client.post(f"{API}/orders/{order['id']}/cancel", headers=owner.headers).status_code == 409
    assert client.get(f"{API}/orders/queue", headers=owner.headers).json()["beats"] == []


def test_delivery_takes_the_bills_checks_more_than_left_short_stock_and_retries(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=2)
    cid = add_customer(client, owner.headers)["id"]
    order = _book(client, owner.headers, cid, [(soap, 5)], key="o-2").json()
    assert _book(client, owner.headers, cid, [(soap, 5)], key="o-2").json()["id"] == order["id"]  # a retry
    # More than is left on the order, or than the godown holds: refused, nothing changes.
    assert _deliver(client, owner.headers, order["id"], [(soap, 6)], "x").json()["code"] == "order_over_delivered"
    assert _deliver(client, owner.headers, order["id"], [(soap, 3)], "y").json()["code"] == "stock_short_godown"
    assert _deliver(client, owner.headers, order["id"], [(soap, 0)], "z").json()["code"] == "order_nothing_delivered"
    again = client.get(f"{API}/orders/{order['id']}", headers=owner.headers).json()
    assert (again["status"], _line(again, soap)["delivered"], again["bills"]) == ("booked", "0.000", [])
    # A delivery sent twice (a lost response) makes one bill.
    first = _deliver(client, owner.headers, order["id"], [(soap, 2)], "d-3").json()
    second = _deliver(client, owner.headers, order["id"], [(soap, 2)], "d-3").json()
    assert first["bill"]["id"] == second["bill"]["id"] and len(second["order"]["bills"]) == 1
    assert _line(second["order"], soap)["delivered"] == "2.000"


def test_schemes_show_at_booking_and_the_bill_applies_them_to_what_was_delivered(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=100)
    cid = add_customer(client, owner.headers)["id"]
    assert _scheme(client, owner.headers, "10+1 Soap", [soap], buyQty="10", freeQty="1",
                   freeItemId=soap).status_code == 200
    order = _book(client, owner.headers, cid, [(soap, 10)]).json()
    assert _line(order, soap)["schemeName"] == "10+1 Soap"
    part = _deliver(client, owner.headers, order["id"], [(soap, 6)], "s-1").json()["bill"]
    assert [s for s in part["schemes"] if s["status"] == "applied"] == []  # 6 doesn't earn 10+1
    rest = _deliver(client, owner.headers, order["id"], [(soap, 4)], "s-2").json()["bill"]
    assert [s for s in rest["schemes"] if s["status"] == "applied"] == []


def test_staff_book_on_their_beat_and_deliver_what_is_loaded_on_their_van(make_user, client):
    owner, [(ravi_id, ravi), (sita_id, sita)] = _team(make_user, client, "staff", "staff")
    soap = _item(client, owner.headers, "Soap", opening=20)
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    beat = _beat(client, owner, "Monday north", user_id=ravi_id, customers=[cid])

    # Staff book from the products list (name and price, never the purchase price).
    items = client.get(f"{API}/order-items?q=Soap", headers=ravi).json()["items"]
    assert [(i["name"], i["sale_price"], i["purchase_price"]) for i in items] == [("Soap", 100, 0)]
    assert client.get(f"{API}/items", headers=ravi).status_code == 403  # the catalogue itself stays closed

    r = _book(client, ravi, cid, [(soap, 5)], beat=beat["id"])
    assert r.status_code == 200, r.text
    order = r.json()
    assert order["createdByName"] and order["beatName"] == "Monday north"
    # Booking on the beat is the visit.
    today = client.get(f"{API}/beats/today", headers=ravi).json()
    shop = next(s for b in today for s in b["retailers"] if s["customer_id"] == cid)
    assert shop["today_visit"]["outcome"] == "visited_ordered"
    assert _book(client, sita, cid, [(soap, 1)], beat=beat["id"]).status_code == 403  # not her beat
    assert client.get(f"{API}/orders/{order['id']}", headers=sita).status_code == 404

    # Not loaded: it would come from the godown, which only the owner moves.
    assert _deliver(client, ravi, order["id"], [(soap, 5)], "r-1").status_code == 403
    assert client.post(f"{API}/orders/{order['id']}/load", headers=ravi, json={"vanUserId": ravi_id}).status_code == 403
    r = client.post(f"{API}/orders/{order['id']}/load", headers=owner.headers, json={"vanUserId": ravi_id})
    assert r.status_code == 200 and r.json()["status"] == "loaded" and r.json()["vanUserId"] == ravi_id
    assert client.post(f"{API}/orders/{order['id']}/cancel", headers=ravi).status_code == 403  # loaded: owner's call

    assert _transfer(client, owner.headers, soap, 5, ravi_id).status_code == 200
    r = _deliver(client, ravi, order["id"], [(soap, 5)], "r-2")
    assert r.status_code == 200, r.text
    assert (r.json()["bill"]["location"], r.json()["bill"]["vanUserId"]) == ("van", ravi_id)
    assert _levels(client, owner.headers, soap)["godown"] == "15.000"  # the van's stock went, not the godown's


def test_the_queue_groups_by_beat_in_visit_order_with_totals_and_fill_rates(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap", opening=8)
    oil = _item(client, owner.headers, "Oil", opening=100)
    first = add_customer(client, owner.headers, full_name="First Shop")["id"]
    second = add_customer(client, owner.headers, full_name="Second Shop")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[first, second])
    # Booked out of visit order; the queue puts them back in it.
    late = _book(client, ravi, second, [(soap, 5), (oil, 2)], beat=beat["id"]).json()
    early = _book(client, ravi, first, [(soap, 5)], beat=beat["id"]).json()
    walk_in = _book(client, owner.headers, add_customer(client, owner.headers)["id"], [(oil, 1)]).json()

    q = client.get(f"{API}/orders/queue", headers=owner.headers).json()
    north, no_beat = q["beats"]
    assert (north["beatName"], no_beat["beatId"]) == ("North", None)
    assert [o["id"] for o in north["orders"]] == [early["id"], late["id"]]
    assert {t["name"]: (t["remaining"], t["short"]) for t in north["totals"]} == {
        "Oil": ("2.000", "0.000"), "Soap": ("10.000", "2.000")}  # 8 in stock: the later order is 2 short
    assert [o["id"] for o in no_beat["orders"]] == [walk_in["id"]]

    _deliver(client, owner.headers, late["id"], [(soap, 3), (oil, 2)], "q-1")  # 5 of 7 for that shop
    north = client.get(f"{API}/orders/queue", headers=owner.headers).json()["beats"][0]
    assert north["fillRateToday"] == "41.7"  # 5 delivered of 12 ordered on the beat today
    # Staff see only their own orders on the queue.
    mine = client.get(f"{API}/orders/queue", headers=ravi).json()["beats"]
    assert [b["beatName"] for b in mine] == ["North"]

    rate = client.get(f"{API}/orders/fill-rate", headers=owner.headers).json()
    assert [(r["beatName"], r["date"], r["ordered"], r["delivered"], r["fillRate"]) for r in rate["byBeatDay"]
            if r["beatId"] == beat["id"]] == [("North", today_iso(), "12.000", "5.000", "41.7")]
    week = next(r for r in rate["bySalesmanWeek"] if r["userId"] == ravi_id)
    assert (week["ordered"], week["delivered"], week["fillRate"]) == ("12.000", "5.000", "41.7")
    assert client.get(f"{API}/orders/fill-rate", headers=ravi).status_code == 403


def test_a_cancelled_order_with_nothing_delivered_leaves_the_fill_rate_alone(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=10)
    cid = add_customer(client, owner.headers)["id"]
    kept = _book(client, owner.headers, cid, [(soap, 4)]).json()
    dropped = _book(client, owner.headers, cid, [(soap, 4)]).json()
    _deliver(client, owner.headers, kept["id"], [(soap, 2)], "f-1")
    client.post(f"{API}/orders/{dropped['id']}/cancel", headers=owner.headers)
    # Kept was part delivered, then the rest cancelled: its shortfall counts.
    client.post(f"{API}/orders/{kept['id']}/cancel", headers=owner.headers)
    [row] = [r for r in client.get(f"{API}/orders/fill-rate", headers=owner.headers).json()["byBeatDay"]]
    assert (row["ordered"], row["delivered"], row["fillRate"]) == ("4.000", "2.000", "50")


# --- Booked with no signal: synced later, counted on the day it was booked ----------

def test_an_order_booked_offline_counts_on_its_own_day_and_a_discarded_one_never_arrives(make_user, client):
    from datetime import date, timedelta

    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap", opening=50)
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[cid])
    yesterday = (date.fromisoformat(today_iso()) - timedelta(days=1)).isoformat()
    body = {"clientId": "off-1", "customerId": cid, "beatId": beat["id"], "orderedAt": f"{yesterday}T18:30:00+05:30",
            "lines": [{"itemId": soap, "quantity": 4}]}
    r = client.post(f"{API}/orders", headers=ravi, json=body)
    assert r.status_code == 200, r.text
    assert (r.json()["orderedOn"], r.json()["orderedAt"]) == (yesterday, f"{yesterday}T18:30:00+05:30")
    assert client.post(f"{API}/orders", headers=ravi, json=body).json()["id"] == r.json()["id"]  # synced twice: once
    [visit] = client.get(f"{API}/visits?beatId={beat['id']}", headers=owner.headers).json()
    assert (visit["outcome"], visit["visited_at"]) == ("visited_ordered", f"{yesterday}T18:30:00+05:30")
    rate = client.get(f"{API}/orders/fill-rate", headers=owner.headers).json()
    assert [r["date"] for r in rate["byBeatDay"]] == [yesterday]

    future = {**body, "clientId": "off-2", "orderedAt": "2099-01-01T10:00:00+05:30"}
    assert client.post(f"{API}/orders", headers=ravi, json=future).status_code == 422
    # The owner discards a queued order on the phone: a late retry is refused, never booked.
    assert client.post(f"{API}/sync/discard", headers=owner.headers,
                       json={"clientId": "off-3", "kind": "order", "summary": "Gupta Stores"}).status_code == 200
    r = client.post(f"{API}/orders", headers=ravi, json={**body, "clientId": "off-3"})
    assert (r.status_code, r.json()["code"]) == (410, "entry_discarded")
    # And one already on the server can't be discarded.
    assert client.post(f"{API}/sync/discard", headers=owner.headers,
                       json={"clientId": "off-1", "kind": "order"}).status_code == 409


# --- The owner's agreed rate: on the order, then on its bill --------------------------

def test_the_owner_agrees_a_rate_and_the_bill_uses_it_staff_cannot(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap", opening=50)  # sale price 100
    cid = add_customer(client, owner.headers)["id"]

    # Staff book at the item's price only.
    assert client.post(f"{API}/orders", headers=ravi, json={
        "customerId": cid, "lines": [{"itemId": soap, "quantity": 5, "rate": "90"}]}).status_code == 403
    order = _book(client, ravi, cid, [(soap, 10)]).json()
    assert (_line(order, soap)["rate"], _line(order, soap)["price"]) == (None, "100.00")

    # The owner agrees ₹95 on the queue; staff can't.
    assert client.post(f"{API}/orders/{order['id']}/rates", headers=ravi,
                       json={"lines": [{"itemId": soap, "rate": "95"}]}).status_code == 403
    r = client.post(f"{API}/orders/{order['id']}/rates", headers=owner.headers,
                    json={"lines": [{"itemId": soap, "rate": "95"}]})
    assert r.status_code == 200 and _line(r.json(), soap)["rate"] == "95.00"
    assert client.post(f"{API}/orders/{order['id']}/rates", headers=owner.headers,
                       json={"lines": [{"itemId": soap, "rate": "-1"}]}).status_code == 422

    bill = _deliver(client, owner.headers, order["id"], [(soap, 4)], "rate-1").json()["bill"]
    [line] = bill["lines"]
    assert (line["rate"], line["rateChanged"], bill["total"]) == ("95.00", True, "380.00")

    # Back to the item's price: the next delivery bills at 100.
    r = client.post(f"{API}/orders/{order['id']}/rates", headers=owner.headers,
                    json={"lines": [{"itemId": soap, "rate": "100"}]})
    assert _line(r.json(), soap)["rate"] is None
    bill = _deliver(client, owner.headers, order["id"], [(soap, 6)], "rate-2").json()["bill"]
    assert (bill["lines"][0]["rate"], bill["lines"][0]["rateChanged"]) == ("100.00", False)

    # The owner can agree a rate while booking, too.
    own = client.post(f"{API}/orders", headers=owner.headers, json={
        "customerId": cid, "lines": [{"itemId": soap, "quantity": 2, "rate": "92.50"}]}).json()
    assert _line(own, soap)["rate"] == "92.50"
