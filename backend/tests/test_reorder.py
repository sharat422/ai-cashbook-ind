"""W5: reorder suggestions from what the retailers took (offtake over 14 and
28 days), stock and the owner's cover days, with the maths shown; a purchase
order per supplier that stock purchases are received against; slow movers
listed with the capital they tie up and never suggested."""

from datetime import date, timedelta

from conftest import today_iso
from test_stock import API, _item, _levels, _team


def _ago(days: int) -> str:
    return (date.fromisoformat(today_iso()) - timedelta(days=days)).isoformat()


def _stock_move(client, headers, item, kind, qty, day, **extra):
    body = {"kind": kind, "itemId": item, "quantity": qty, "location": "godown", "date": day, **extra}
    if kind == "purchase":
        body = {"supplier": "Hindustan Distributors", "unitPrice": "80", "billRef": "HD/1", **body}
    r = client.post(f"{API}/stock/moves", headers=headers, json=body)
    return r


def _suggest(client, headers):
    r = client.get(f"{API}/purchase-orders/suggestions", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _row(s, item):
    return next(r for r in s["items"] if r["itemId"] == item)


def _selling_2_a_day_with_10_in_stock(client, headers):
    soap = _item(client, headers, "Soap")
    assert _stock_move(client, headers, soap, "purchase", 66, _ago(30)).status_code == 200
    assert _stock_move(client, headers, soap, "sale", 28, _ago(20)).status_code == 200  # 56 in 28 days,
    assert _stock_move(client, headers, soap, "sale", 28, _ago(5)).status_code == 200   # 28 in the last 14
    return soap


def test_2_a_day_10_in_stock_21_days_cover_suggests_32_order_and_receive_it(make_user, client):
    owner = make_user()
    soap = _selling_2_a_day_with_10_in_stock(client, owner.headers)
    row = _row(_suggest(client, owner.headers), soap)
    assert (row["sold14"], row["sold28"], row["daily14"], row["daily28"], row["daily"]) == \
        ("28.000", "56.000", "2.000", "2.000", "2.000")
    assert (row["coverDays"], row["coverIsDefault"], row["need"], row["stock"], row["onOrder"], row["suggested"]) == \
        (21, True, "42.000", "10.000", "0.000", "32.000")

    # The owner's cover days change the suggestion; back to the default.
    assert client.put(f"{API}/items/{soap}/cover-days", headers=owner.headers, json={"coverDays": 28}).status_code == 200
    assert _row(_suggest(client, owner.headers), soap)["suggested"] == "46.000"
    client.put(f"{API}/items/{soap}/cover-days", headers=owner.headers, json={"coverDays": None})

    r = client.post(f"{API}/purchase-orders", headers=owner.headers, json={
        "clientId": "po-1", "supplier": "Hindustan Distributors", "lines": [{"itemId": soap, "quantity": "32", "unitPrice": "80"}]})
    assert r.status_code == 200, r.text
    po = r.json()
    assert (po["number"], po["status"], po["supplierName"]) == ("PO-1", "ordered", "Hindustan Distributors")
    assert client.post(f"{API}/purchase-orders", headers=owner.headers, json={
        "clientId": "po-1", "supplier": "X", "lines": [{"itemId": soap, "quantity": "1"}]}).json()["id"] == po["id"]  # a retry
    row = _row(_suggest(client, owner.headers), soap)
    assert (row["onOrder"], row["suggested"]) == ("32.000", "0.000")  # already on order: not suggested again
    assert _levels(client, owner.headers, soap)["godown"] == "10.000"  # ordering moves no stock

    # Receive 20: part received, 12 still to come; the stock and the purchase expense as for any purchase.
    r = _stock_move(client, owner.headers, soap, "purchase", 20, today_iso(), purchaseOrderId=po["id"], billRef="HD/77")
    assert r.status_code == 200, r.text
    assert r.json()[0]["purchaseOrderId"] == po["id"]
    po = client.get(f"{API}/purchase-orders/{po['id']}", headers=owner.headers).json()
    assert (po["status"], po["lines"][0]["received"], po["lines"][0]["outstanding"]) == ("part_received", "20.000", "12.000")
    assert [(x["quantity"], x["billRef"]) for x in po["receipts"]] == [("20.000", "HD/77")]
    assert _levels(client, owner.headers, soap)["godown"] == "30.000"

    # More than is still to come is refused; the rest closes it; then nothing more.
    r = _stock_move(client, owner.headers, soap, "purchase", 13, today_iso(), purchaseOrderId=po["id"])
    assert r.json()["code"] == "po_over_received"
    assert _stock_move(client, owner.headers, soap, "purchase", 12, today_iso(), purchaseOrderId=po["id"]).status_code == 200
    po = client.get(f"{API}/purchase-orders/{po['id']}", headers=owner.headers).json()
    assert (po["status"], po["lines"][0]["outstanding"]) == ("received", "0.000")
    assert _stock_move(client, owner.headers, soap, "purchase", 1, today_iso(), purchaseOrderId=po["id"]).json()["code"] == "po_closed"
    assert client.get(f"{API}/purchase-orders", headers=owner.headers).json() == []  # nothing open
    # Reversing the last receipt puts it back on the order.
    last = po["receipts"][-1]["moveId"]
    assert client.post(f"{API}/stock/moves/{last}/reverse", headers=owner.headers).status_code == 200
    po = client.get(f"{API}/purchase-orders/{po['id']}", headers=owner.headers).json()
    assert (po["status"], po["lines"][0]["outstanding"]) == ("part_received", "12.000")


def test_slow_movers_are_listed_with_their_value_and_never_suggested(make_user, client):
    owner = make_user()
    old = _item(client, owner.headers, "Old stock")
    assert _stock_move(client, owner.headers, old, "purchase", 15, _ago(45)).status_code == 200
    assert _stock_move(client, owner.headers, old, "sale", 5, _ago(40)).status_code == 200  # nothing in 28 days
    s = _suggest(client, owner.headers)
    assert [r["itemId"] for r in s["items"]] == []
    assert s["slowMovers"] == [{"itemId": old, "name": "Old stock", "unit": "box", "stock": "10.000",
                                "value": "800.00", "suggested": "0.000"}]  # 10 × ₹80 tied up


def test_only_the_owner_orders_and_cancelling_stops_it(make_user, client):
    owner, [(_, ravi)] = _team(make_user, client, "staff")
    soap = _item(client, owner.headers, "Soap")
    body = {"supplier": "Sharma Traders", "lines": [{"itemId": soap, "quantity": "5"}]}
    assert client.post(f"{API}/purchase-orders", headers=ravi, json=body).status_code == 403
    assert client.get(f"{API}/purchase-orders/suggestions", headers=ravi).status_code == 403
    po = client.post(f"{API}/purchase-orders", headers=owner.headers, json=body).json()
    assert client.post(f"{API}/purchase-orders", headers=owner.headers, json={
        "supplier": "X", "lines": [{"itemId": soap, "quantity": "1"}, {"itemId": soap, "quantity": "2"}]}).status_code == 422
    r = client.post(f"{API}/purchase-orders/{po['id']}/cancel", headers=owner.headers)
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert _stock_move(client, owner.headers, soap, "purchase", 1, today_iso(), purchaseOrderId=po["id"]).json()["code"] == "po_closed"
    # A purchase without an order is exactly as before.
    assert _stock_move(client, owner.headers, soap, "purchase", 4, today_iso()).status_code == 200
    assert client.get(f"{API}/purchase-orders?status=all", headers=owner.headers).json()[0]["status"] == "cancelled"
