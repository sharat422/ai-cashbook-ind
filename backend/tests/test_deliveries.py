"""W2: proof of delivery at the door and the driver's day. The godown bills an
order at dispatch; the driver confirms what was taken (with who took it and a
signature or photo). What wasn't taken goes back by a reversal bill — the one
returns path — so the ledger and the stock are right in the same step."""

import base64

from conftest import _login, today_iso
from helpers import add_customer, add_ledger
from test_beats import _beat
from test_orders import _book, _line
from test_schemes import _scheme
from test_stock import API, _item, _levels, _team, _transfer

SIGNATURE = {"kind": "signature", "strokes": ["M10 20 L30 40 L50 45", "M60 20 L80 60"], "width": 300, "height": 150}


def _out_for_delivery(make_user, client, qty=10, stock=10):
    """An order for `qty` Soap at Gupta Stores on Ravi's beat, loaded on his van
    and billed at dispatch from the van."""
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap", opening=stock)  # ₹100
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[cid])
    order = _book(client, ravi, cid, [(soap, qty)], beat=beat["id"]).json()
    assert client.post(f"{API}/orders/{order['id']}/load", headers=owner.headers,
                       json={"vanUserId": ravi_id}).status_code == 200
    assert _transfer(client, owner.headers, soap, qty, ravi_id).status_code == 200
    r = client.post(f"{API}/orders/{order['id']}/bill", headers=owner.headers,
                    json={"clientId": f"bill-{order['id']}", "lines": [{"itemId": soap, "quantity": qty}]})
    assert r.status_code == 200, r.text
    return owner, (ravi_id, ravi), soap, cid, beat, r.json()["order"], r.json()["bill"]


def _pod(client, headers, key, *, bill=None, order=None, outcome="delivered", lines=(), **extra):
    return client.post(f"{API}/deliveries", headers=headers, json={
        "clientId": key, "billId": bill, "orderId": order, "outcome": outcome,
        "lines": [{"itemId": i, "quantity": q} for i, q in lines], **extra})


def _van(client, headers, item, user_id):
    return _levels(client, headers, item)["vans"].get(user_id, "0.000")  # an emptied van isn't listed


def _balance(client, headers, cid):
    return client.get(f"{API}/customers/{cid}", headers=headers).json()["outstanding_amount"]


def test_short_by_2_at_the_door_reverses_2_and_puts_them_back_on_the_order(make_user, client):
    owner, (ravi_id, ravi), soap, cid, _, order, bill = _out_for_delivery(make_user, client)
    assert (bill["total"], _van(client, owner.headers, soap, ravi_id)) == ("1000.00", "0.000")
    assert _balance(client, owner.headers, cid) == 1000

    r = _pod(client, ravi, "pod-1", bill=bill["id"], lines=[(soap, 8)], reason="damaged", note="2 cartons torn",
             receiverName="Ramesh", proof=SIGNATURE)
    assert r.status_code == 200, r.text
    pod = r.json()
    assert (pod["outcome"], pod["reason"], pod["receiverName"], pod["proofKind"]) == ("short", "damaged", "Ramesh", "signature")
    assert pod["lines"] == [{"itemId": soap, "name": "Soap", "unit": "box", "billed": "10.000", "delivered": "8.000",
                             "short": "2.000"}]
    assert pod["reversal"]["total"] == "-200.00"  # a reversal bill for the 2

    # Ledger and stock right in the same step.
    assert _balance(client, owner.headers, cid) == 800
    assert _van(client, owner.headers, soap, ravi_id) == "2.000"
    rev = client.get(f"{API}/bills/{pod['reversal']['id']}", headers=owner.headers).json()
    assert (rev["reversesId"], [ln["quantity"] for ln in rev["lines"]]) == (bill["id"], ["-2.000"])
    original = client.get(f"{API}/bills/{bill['id']}", headers=owner.headers).json()
    assert original["status"] == "partly_returned"

    # The 2 are back on the order (on the godown's queue again); fill rate 80%.
    again = client.get(f"{API}/orders/{order['id']}", headers=owner.headers).json()
    assert (again["status"], _line(again, soap)["delivered"], _line(again, soap)["remaining"]) == ("part_billed", "8.000", "2.000")
    assert again["fillRate"] == "80"

    # The proof is kept with the delivery and read through the API (the SVG is the server's own).
    proof = client.get(f"{API}/deliveries/{pod['id']}/proof", headers=owner.headers).json()
    svg = base64.b64decode(proof["data"]).decode()
    assert proof["kind"] == "signature" and svg.startswith("<svg") and '<path d="M10 20 L30 40 L50 45"/>' in svg

    # Once per bill: a retry returns the same; a second confirmation is refused.
    assert _pod(client, ravi, "pod-1", bill=bill["id"]).json()["id"] == pod["id"]
    assert _pod(client, ravi, "pod-2", bill=bill["id"], receiverName="X").json()["code"] == "delivery_settled"


def test_a_part_return_keeps_the_billed_rate_and_discount(make_user, client):
    owner = make_user()
    soap = _item(client, owner.headers, "Soap", opening=50)
    cid = add_customer(client, owner.headers)["id"]
    assert _scheme(client, owner.headers, "Soap 10%", [soap], kind="percent", percent=10).status_code == 200
    order = _book(client, owner.headers, cid, [(soap, 10)]).json()
    bill = client.post(f"{API}/orders/{order['id']}/bill", headers=owner.headers,
                       json={"clientId": "b-1", "lines": [{"itemId": soap, "quantity": 10}]}).json()["bill"]
    assert bill["total"] == "900.00"  # 1,000 less 10%
    pod = _pod(client, owner.headers, "p-1", bill=bill["id"], lines=[(soap, 8)], reason="damaged",
               receiverName="Ramesh").json()
    assert pod["reversal"]["total"] == "-180.00"  # 2 of 10 at the discounted price
    assert _balance(client, owner.headers, cid) == 720
    assert _levels(client, owner.headers, soap)["godown"] == "42.000"


def test_a_refusal_before_billing_moves_nothing_and_closes_the_order(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap", opening=10)
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[cid])
    order = _book(client, ravi, cid, [(soap, 5)], beat=beat["id"]).json()
    client.post(f"{API}/orders/{order['id']}/load", headers=owner.headers, json={"vanUserId": ravi_id})

    assert _pod(client, ravi, "r-0", order=order["id"], outcome="refused").json()["code"] == "delivery_reason_needed"
    assert _pod(client, ravi, "r-x", order=order["id"]).json()["code"] == "order_not_billed"  # delivered needs a bill
    r = _pod(client, ravi, "r-1", order=order["id"], outcome="refused", reason="refused", note="Shop already stocked")
    assert r.status_code == 200, r.text
    assert (r.json()["outcome"], r.json()["reversal"]) == ("refused", None)
    again = client.get(f"{API}/orders/{order['id']}", headers=owner.headers).json()
    assert (again["status"], again["bills"]) == ("refused", [])
    assert _levels(client, owner.headers, soap)["godown"] == "10.000"  # stock untouched
    assert _balance(client, owner.headers, cid) == 0
    assert client.get(f"{API}/orders/queue", headers=owner.headers).json()["beats"] == []  # off the queue
    # Refused with nothing delivered doesn't count against the fill rate.
    assert client.get(f"{API}/orders/fill-rate", headers=owner.headers).json()["byBeatDay"] == []


def test_a_billed_order_refused_at_the_door_goes_back_in_full(make_user, client):
    owner, (ravi_id, ravi), soap, cid, _, order, bill = _out_for_delivery(make_user, client, qty=4, stock=4)
    r = _pod(client, ravi, "rf-1", bill=bill["id"], outcome="refused", reason="no_payment")
    assert r.status_code == 200, r.text
    assert (r.json()["outcome"], r.json()["reversal"]["total"]) == ("refused", "-400.00")
    assert _balance(client, owner.headers, cid) == 0
    assert _van(client, owner.headers, soap, ravi_id) == "4.000"
    assert client.get(f"{API}/bills/{bill['id']}", headers=owner.headers).json()["status"] == "cancelled"
    assert client.get(f"{API}/orders/{order['id']}", headers=owner.headers).json()["status"] == "refused"


def test_the_checks_at_the_door(make_user, client):
    owner, (ravi_id, ravi), soap, cid, _, order, bill = _out_for_delivery(make_user, client)
    assert _pod(client, ravi, "c-1", bill=bill["id"], lines=[(soap, 8)], receiverName="R").json()["code"] == \
        "delivery_reason_needed"  # short needs a reason
    assert _pod(client, ravi, "c-2", bill=bill["id"]).json()["code"] == "delivery_receiver_needed"
    assert _pod(client, ravi, "c-3", bill=bill["id"], lines=[(soap, 11)], receiverName="R").json()["code"] == \
        "delivery_over_billed"
    bad_photo = {"kind": "photo", "contentType": "image/jpeg", "data": base64.b64encode(b"<script>").decode()}
    assert _pod(client, ravi, "c-4", bill=bill["id"], receiverName="R", proof=bad_photo).status_code == 422
    bad_sig = {**SIGNATURE, "strokes": ['M1 1"/><script>alert(1)</script>']}
    assert _pod(client, ravi, "c-5", bill=bill["id"], receiverName="R", proof=bad_sig).status_code == 422
    # Nothing was saved by any of those.
    assert client.get(f"{API}/deliveries/day", headers=ravi).json()["deliveries"] == []
    # Another salesman on the same team can't confirm Ravi's bill.
    mobile = "6" + str(abs(hash((owner.mobile, "sita"))) % 10**9).zfill(9)
    assert client.post(f"{API}/team", headers=owner.headers, json={"mobile": mobile, "role": "staff"}).status_code == 200
    sita = _login(client, mobile)
    assert _pod(client, sita, "c-7", bill=bill["id"], receiverName="R").status_code == 404
    photo = {"kind": "photo", "contentType": "image/jpeg", "data": base64.b64encode(b"\xff\xd8\xff\xe0jpeg").decode()}
    r = _pod(client, ravi, "c-6", bill=bill["id"], receiverName="Ramesh", proof=photo)
    assert (r.status_code, r.json()["outcome"], r.json()["proofKind"]) == (200, "delivered", "photo")
    assert r.json()["reversal"] is None and _balance(client, owner.headers, cid) == 1000


def test_the_driver_cannot_close_the_day_until_every_order_has_an_outcome(make_user, client):
    owner, (ravi_id, ravi), soap, cid, beat, order, bill = _out_for_delivery(make_user, client, qty=3, stock=10)
    other = add_customer(client, owner.headers, full_name="Second Shop")["id"]
    second = client.post(f"{API}/orders", headers=owner.headers, json={
        "customerId": other, "lines": [{"itemId": soap, "quantity": 2}]}).json()
    client.post(f"{API}/orders/{second['id']}/load", headers=owner.headers, json={"vanUserId": ravi_id})
    add_ledger(client, ravi, cid, type="payment", amount=500, date=today_iso(), client_id="cash-1",
               payment_method="cash")

    _pod(client, ravi, "d-1", bill=bill["id"], receiverName="Ramesh", proof=SIGNATURE)
    day = client.get(f"{API}/deliveries/day", headers=ravi).json()
    assert [r["customerName"] for r in day["run"]] == ["Gupta Stores", "Second Shop"]
    assert day["missing"] == [second["id"]]
    assert (day["pods"], day["proofs"], day["cashCollected"]) == (1, 1, "500.00")

    r = client.post(f"{API}/deliveries/day/close", headers=ravi, json={})
    assert (r.status_code, r.json()["code"]) == (409, "day_outcomes_missing")
    assert "Second Shop" in r.json()["detail"]

    assert _pod(client, ravi, "d-2", order=second["id"], outcome="not_attempted", reason="shop_closed").status_code == 200
    r = client.post(f"{API}/deliveries/day/close", headers=ravi, json={})
    assert r.status_code == 200, r.text
    closed = r.json()
    assert closed["closedAt"] and closed["missing"] == []
    assert [(e["customerName"], e["outcome"], e["reason"]) for e in closed["exceptions"]] == [
        ("Second Shop", "not_attempted", "shop_closed")]
    # Staff see only their own day; the owner sees anyone's.
    assert client.get(f"{API}/deliveries/day?userId=someone-else", headers=ravi).status_code == 403
    assert client.get(f"{API}/deliveries/day?userId={ravi_id}", headers=owner.headers).json()["closedAt"]

    # The owner's view: per beat, from the same records.
    status_ = client.get(f"{API}/deliveries/status", headers=owner.headers).json()
    north = next(b for b in status_["beats"] if b["beatName"] == "North")
    assert north["counts"]["delivered"] == 1
    no_beat = next(b for b in status_["beats"] if b["beatId"] is None)
    assert [(o["customerName"], o["status"]) for o in no_beat["orders"]] == [("Second Shop", "not_attempted")]
    assert [(d["name"] != "", d["closedAt"] is not None, d["missing"]) for d in status_["drivers"]] == [(True, True, 0)]
    assert client.get(f"{API}/deliveries/status", headers=ravi).status_code == 403
