"""W6: the Evening orders inbox. A retailer's WhatsApp order is pasted in as it
came; the retailer is matched by phone; a person builds the lines and it
becomes a W1 order (booked) with the message kept for audit — or it's ignored
with a reason. Nothing is turned into an order automatically."""

from helpers import add_customer
from test_beats import _beat
from test_stock import API, _item, _levels, _team


def _paste(client, headers, message, **extra):
    r = client.post(f"{API}/order-drafts", headers=headers, json={"message": message, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def _convert(client, headers, draft_id, lines, key, **extra):
    return client.post(f"{API}/order-drafts/{draft_id}/convert", headers=headers, json={
        "clientId": key, "lines": [{"itemId": i, "quantity": q} for i, q in lines], **extra})


def test_paste_match_by_phone_convert_to_a_booked_order_and_ignore_a_duplicate(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    maggi = _item(client, owner.headers, "Maggi", opening=50)
    aata = _item(client, owner.headers, "Aata", opening=50)
    gupta = add_customer(client, owner.headers, full_name="Gupta Stores", mobile="9876543210")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[gupta])

    d = _paste(client, ravi, "10 Maggi, 5 Aata", phone="+91 98765-43210", receivedAt="2026-12-04T20:45:00+05:30")
    assert (d["status"], d["customerId"], d["customerName"], d["phone"]) == ("new", gupta, "Gupta Stores", "9876543210")
    assert d["receivedAt"] == "2026-12-04T20:45:00+05:30" and d["orderId"] is None
    assert [x["id"] for x in client.get(f"{API}/order-drafts", headers=owner.headers).json()] == [d["id"]]

    r = _convert(client, ravi, d["id"], [(maggi, 10), (aata, 5)], "wa-1")
    assert r.status_code == 200, r.text
    order, draft = r.json()["order"], r.json()["draft"]
    assert (order["status"], order["customerId"], order["beatId"]) == ("booked", gupta, beat["id"])  # their one beat
    assert sorted((ln["name"], ln["ordered"]) for ln in order["lines"]) == [("Aata", "5.000"), ("Maggi", "10.000")]
    assert order["whatsapp"] == {"draftId": d["id"], "receivedAt": "2026-12-04T20:45:00+05:30",
                                 "message": "10 Maggi, 5 Aata"}  # the message stays with the order
    assert order["orderedOn"] == "2026-12-04"  # ordered when the retailer sent it
    assert (draft["status"], draft["orderId"], draft["orderStatus"]) == ("converted", order["id"], "booked")
    assert _levels(client, owner.headers, maggi)["godown"] == "50.000"  # booking takes no stock
    assert client.get(f"{API}/visits?beatId={beat['id']}", headers=owner.headers).json() == []  # not a visit
    # A retry is the same order; a second conversion is refused.
    assert _convert(client, ravi, d["id"], [(maggi, 10)], "wa-1").json()["order"]["id"] == order["id"]
    assert _convert(client, ravi, d["id"], [(maggi, 10)], "wa-2").json()["code"] == "draft_closed"
    # The morning queue shows it came from WhatsApp.
    [north] = [b for b in client.get(f"{API}/orders/queue", headers=owner.headers).json()["beats"] if b["beatId"] == beat["id"]]
    assert north["orders"][0]["whatsapp"]["message"] == "10 Maggi, 5 Aata"

    # The same message forwarded twice: ignored as a duplicate, with the reason; no order.
    dup = _paste(client, ravi, "10 Maggi, 5 Aata", phone="9876543210")
    assert client.post(f"{API}/order-drafts/{dup['id']}/ignore", headers=ravi, json={"reason": "spam"}).json()["code"] == \
        "draft_reason_needed"
    r = client.post(f"{API}/order-drafts/{dup['id']}/ignore", headers=ravi, json={"reason": "duplicate", "note": "sent twice"})
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["ignoreReason"], r.json()["note"], r.json()["orderId"]) == \
        ("ignored", "duplicate", "sent twice", None)
    assert _convert(client, ravi, dup["id"], [(maggi, 1)], "wa-3").json()["code"] == "draft_closed"
    assert client.get(f"{API}/order-drafts", headers=owner.headers).json() == []  # nothing new left
    assert len(client.get(f"{API}/order-drafts?status=all", headers=owner.headers).json()) == 2


def test_an_unknown_number_is_matched_by_hand_and_a_number_in_the_text_is_used(make_user, client):
    owner = make_user()
    maggi = _item(client, owner.headers, "Maggi", opening=20)
    gupta = add_customer(client, owner.headers, full_name="Gupta Stores", mobile="9876543210")["id"]
    other = add_customer(client, owner.headers, full_name="New Shop", mobile="9123456780")["id"]

    by_text = _paste(client, owner.headers, "From 98765 43210: 2 Maggi please")
    assert by_text["customerId"] == gupta  # the number in the message
    unknown = _paste(client, owner.headers, "3 Maggi", phone="9000000001")
    assert (unknown["customerId"], unknown["customerName"]) == (None, None)  # "unknown — match it"
    assert _convert(client, owner.headers, unknown["id"], [(maggi, 3)], "u-1").json()["code"] == "draft_unmatched"
    r = client.post(f"{API}/order-drafts/{unknown['id']}/match", headers=owner.headers, json={"customerId": other})
    assert r.json()["customerName"] == "New Shop"
    r = _convert(client, owner.headers, unknown["id"], [(maggi, 3)], "u-2")
    assert r.status_code == 200, r.text
    assert (r.json()["order"]["customerId"], r.json()["order"]["beatId"]) == (other, None)  # on no beat


def test_who_can_triage(make_user, client):
    owner, [(_, acct)] = _team(make_user, client, "accountant")
    _item(client, owner.headers, "Maggi")
    assert client.post(f"{API}/order-drafts", headers=acct, json={"message": "2 Maggi"}).status_code == 403
    _paste(client, owner.headers, "2 Maggi")
    assert len(client.get(f"{API}/order-drafts", headers=acct).json()) == 1  # the accountant can read the inbox
    assert client.post(f"{API}/order-drafts", headers=owner.headers, json={"message": "   "}).status_code == 422
