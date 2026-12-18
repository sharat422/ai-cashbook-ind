"""W4: batches and expiry on top of the stock engine. A purchase may carry a
batch and expiry (required for a perishable item); stock leaves soonest-expiry
first (FEFO), the split recorded on the move; expired or damaged stock leaves
by its own move. Stock with no batch behaves exactly as before."""

from datetime import date, timedelta

from conftest import today_iso
from helpers import add_customer
from test_schemes import _bill
from test_stock import API, _levels, _move, _team, _transfer


def _in(days: int) -> str:
    return (date.fromisoformat(today_iso()) + timedelta(days=days)).isoformat()


def _item(client, headers, name="Milk", perishable=True):
    r = client.post(f"{API}/items", headers=headers, json={
        "name": name, "unit": "pcs", "purchase_price": 20, "sale_price": 25, "track_stock": True,
        "perishable": perishable})
    assert r.status_code == 200, r.text
    assert r.json()["perishable"] is perishable
    return r.json()["id"]


def _risk(client, headers):
    r = client.get(f"{API}/stock/expiry", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _batches(client, headers, item):
    """{(batch, expiry): qty} from the moves' recorded splits, summed."""
    out: dict = {}
    for m in client.get(f"{API}/stock/moves?itemId={item}", headers=headers).json():
        for p in m["batches"]:
            out[(p["batch"], p["expiry"])] = out.get((p["batch"], p["expiry"]), 0) + float(p["qty"]) * (1 if float(m["quantity"]) > 0 else -1)
    return out


def test_fefo_sells_the_soonest_expiry_first_and_the_risk_list_shows_it(make_user, client):
    owner = make_user()
    milk = _item(client, owner.headers)
    assert _move(client, owner.headers, milk, "purchase", 10, batch="A", expiry=_in(10)).status_code == 200
    assert _move(client, owner.headers, milk, "purchase", 10, batch="B", expiry=_in(40)).status_code == 200

    r = _move(client, owner.headers, milk, "sale", 5)
    assert r.status_code == 200, r.text
    assert r.json()[0]["batches"] == [{"batch": "A", "expiry": _in(10), "qty": "5.000"}]  # the split, on the move
    assert _batches(client, owner.headers, milk) == {("A", _in(10)): 5.0, ("B", _in(40)): 10.0}

    [risk] = _risk(client, owner.headers)  # 30 days: batch A only
    assert (risk["batch"], risk["expiry"], risk["qty"], risk["value"], risk["expired"], risk["daysLeft"]) == \
        ("A", _in(10), "5.000", "400.00", False, 10)  # at the latest purchase price (₹80)

    # Segregate 2: saleable stock drops by 2, from batch A, as its own move in the history.
    r = client.post(f"{API}/stock/segregate", headers=owner.headers, json={
        "itemId": milk, "quantity": 2, "batch": "A", "expiry": _in(10), "reason": "expired", "date": today_iso()})
    assert r.status_code == 200, r.text
    assert (r.json()[0]["kind"], r.json()[0]["quantity"]) == ("expired", "-2.000")
    assert _levels(client, owner.headers, milk)["godown"] == "13.000"
    assert _risk(client, owner.headers)[0]["qty"] == "3.000"
    history = client.get(f"{API}/stock/moves?itemId={milk}", headers=owner.headers).json()
    assert [(m["kind"], m["quantity"], m["batches"]) for m in history if m["kind"] == "expired"] == [
        ("expired", "-2.000", [{"batch": "A", "expiry": _in(10), "qty": "2.000"}])]
    # More than the batch holds is refused; nothing moves.
    r = client.post(f"{API}/stock/segregate", headers=owner.headers, json={
        "itemId": milk, "quantity": 4, "batch": "A", "expiry": _in(10), "reason": "damaged", "date": today_iso()})
    assert r.json()["code"] == "stock_short_batch"
    assert _levels(client, owner.headers, milk)["godown"] == "13.000"
    # The segregation is reversible, back into its batch.
    expired_id = next(m["id"] for m in history if m["kind"] == "expired")
    assert client.post(f"{API}/stock/moves/{expired_id}/reverse", headers=owner.headers).status_code == 200
    assert _risk(client, owner.headers)[0]["qty"] == "5.000"


def test_perishable_needs_an_expiry_and_stock_with_no_batch_is_unchanged(make_user, client):
    owner = make_user()
    milk = _item(client, owner.headers)
    r = _move(client, owner.headers, milk, "purchase", 5)
    assert r.json()["code"] == "expiry_required"
    assert _move(client, owner.headers, milk, "purchase", 5, expiry=_in(-1)).json()["code"] == "expiry_passed"

    soap = _item(client, owner.headers, "Soap", perishable=False)
    assert _move(client, owner.headers, soap, "purchase", 8).status_code == 200  # exactly as before
    r = _move(client, owner.headers, soap, "sale", 3)
    assert (r.json()[0]["batches"], _levels(client, owner.headers, soap)["godown"]) == ([], "5.000")
    # A batch with no expiry goes after stock with no batch; neither shows on the risk list.
    assert _move(client, owner.headers, soap, "purchase", 4, batch="S1").status_code == 200
    r = _move(client, owner.headers, soap, "sale", 6)
    assert r.json()[0]["batches"] == [{"batch": "S1", "expiry": None, "qty": "1.000"}]
    assert _risk(client, owner.headers) == []


def test_batches_travel_with_a_transfer_and_come_back_with_a_return(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    milk = _item(client, owner.headers)
    _move(client, owner.headers, milk, "purchase", 6, batch="A", expiry=_in(5))
    _move(client, owner.headers, milk, "purchase", 6, batch="B", expiry=_in(20))
    r = _transfer(client, owner.headers, milk, 8, ravi_id)
    assert r.status_code == 200, r.text
    assert [m["batches"] for m in r.json()] == [[{"batch": "A", "expiry": _in(5), "qty": "6.000"},
                                                {"batch": "B", "expiry": _in(20), "qty": "2.000"}]] * 2
    vans = {(x["batch"], x["location"]): x["qty"] for x in _risk(client, owner.headers)}
    assert vans == {("A", "van"): "6.000", ("B", "van"): "2.000", ("B", "godown"): "4.000"}

    # A bill from the van takes FEFO; returning it puts the goods back in their batch.
    cid = add_customer(client, owner.headers)["id"]
    bill = _bill(client, ravi, cid, [(milk, 4)], location="van", van=ravi_id).json()
    sale = [m for m in client.get(f"{API}/stock/moves?itemId={milk}", headers=owner.headers).json()
            if m["kind"] == "sale" and m["quantity"] == "-4.000"]
    assert sale[0]["batches"] == [{"batch": "A", "expiry": _in(5), "qty": "4.000"}]
    r = client.post(f"{API}/bills/{bill['id']}/cancel", headers=owner.headers, json={})
    assert r.status_code == 200, r.text
    van_a = next(x for x in _risk(client, owner.headers) if x["batch"] == "A" and x["location"] == "van")
    assert van_a["qty"] == "6.000"


def test_reversing_a_purchase_takes_its_own_batch_and_a_count_proposes_expired_stock(make_user, client):
    owner = make_user()
    milk = _item(client, owner.headers)
    old_day = (date.fromisoformat(today_iso()) - timedelta(days=20)).isoformat()
    # Bought 20 days ago, expired 5 days ago.
    r = client.post(f"{API}/stock/moves", headers=owner.headers, json={
        "kind": "purchase", "itemId": milk, "quantity": 4, "location": "godown", "date": old_day,
        "supplier": "Dairy Co", "unitPrice": "20", "billRef": "D-1", "batch": "OLD", "expiry": _in(-5)})
    assert r.status_code == 200, r.text
    fresh = _move(client, owner.headers, milk, "purchase", 10, batch="NEW", expiry=_in(25)).json()[0]

    # Reversing the fresh purchase takes batch NEW out (not the older one FEFO would pick).
    assert client.post(f"{API}/stock/moves/{fresh['id']}/reverse", headers=owner.headers).status_code == 200
    assert [(x["batch"], x["qty"], x["expired"]) for x in _risk(client, owner.headers)] == [("OLD", "4.000", True)]

    # A count finds 3 (one went missing): the batches shrink to fit, and the expired batch is proposed.
    r = client.post(f"{API}/stock/counts", headers=owner.headers, json={
        "location": "godown", "date": today_iso(), "lines": [{"itemId": milk, "counted": 3}]})
    assert r.status_code == 200, r.text
    [line] = r.json()["lines"]
    assert line["expired"] == [{"batch": "OLD", "expiry": _in(-5), "qty": "3.000"}]
    r = client.post(f"{API}/stock/segregate", headers=owner.headers, json={
        "itemId": milk, "quantity": 3, "batch": "OLD", "expiry": _in(-5), "reason": "expired", "date": today_iso()})
    assert r.status_code == 200, r.text
    assert _levels(client, owner.headers, milk)["godown"] == "0.000" and _risk(client, owner.headers) == []


def test_the_owner_report_has_a_line_for_stock_at_risk(make_user, client):
    owner = make_user()
    milk = _item(client, owner.headers)
    _move(client, owner.headers, milk, "purchase", 5, batch="A", expiry=_in(7))
    _move(client, owner.headers, milk, "purchase", 5, batch="B", expiry=_in(90))
    r = client.get(f"{API}/reports/summary", headers=owner.headers, params={"from": today_iso(), "to": today_iso()})
    assert r.json()["expiry_risk"] == {"batches": 1, "expired": 0, "value": "400.00"}


def _expired_purchase(client, h, milk):
    r = _move(client, h, milk, "purchase", 4, date=_in(-20), batch="OLD", expiry=_in(-5))
    assert r.status_code == 200, r.text


def test_expired_units_are_never_used_as_loose_stock_or_for_a_bill(user, client):
    h = user.headers
    cid = add_customer(client, h)["id"]
    milk = _item(client, h)
    _expired_purchase(client, h, milk)
    assert _move(client, h, milk, "sale", 1).status_code == 422
    assert _bill(client, h, cid, [(milk, 1)], day=_in(-7)).status_code == 422
    assert _levels(client, h, milk)["godown"] == "4.000"
    assert _move(client, h, milk, "purchase", 10, batch="NEW", expiry=_in(25)).status_code == 200
    bill = _bill(client, h, cid, [(milk, 2)], cid_key="milk-1")
    assert bill.status_code == 200, bill.text
    assert _bill(client, h, cid, [(milk, 2)], cid_key="milk-1").json()["id"] == bill.json()["id"]
    r = _bill(client, h, cid, [(milk, 9)])
    assert r.status_code == 422
    assert r.json()["params"]["lines"][0]["available"] == "8.000"
    assert _move(client, h, milk, "sale", 9).status_code == 422
    assert _levels(client, h, milk)["godown"] == "12.000"
    assert _batches(client, h, milk) == {("OLD", _in(-5)): 4, ("NEW", _in(25)): 8}
    assert client.post(f"{API}/stock/segregate", headers=h, json={
        "itemId": milk, "quantity": 4, "batch": "OLD", "expiry": _in(-5),
        "reason": "expired", "date": today_iso()}).status_code == 200
    assert _levels(client, h, milk)["godown"] == "8.000"


def test_van_load_uses_only_eligible_batches_including_expiry_day(make_user, client):
    owner, [(van, _staff)] = _team(make_user, client, "staff")
    h = owner.headers
    milk = _item(client, h)
    _expired_purchase(client, h, milk)
    assert _transfer(client, h, milk, 1, van).status_code == 422
    assert _move(client, h, milk, "purchase", 2, batch="TODAY", expiry=today_iso()).status_code == 200
    r = _transfer(client, h, milk, 2, van)
    assert r.status_code == 200, r.text
    assert r.json()[0]["batches"][0]["batch"] == "TODAY"
    assert _levels(client, h, milk)["godown"] == "4.000"


def test_expired_stock_cannot_cover_a_scheme_freebie(user, client):
    from test_schemes import _scheme
    h = user.headers
    cid = add_customer(client, h)["id"]
    milk = _item(client, h)
    _expired_purchase(client, h, milk)
    assert _move(client, h, milk, "purchase", 10, batch="OK", expiry=_in(5)).status_code == 200
    assert _scheme(client, h, "Milk 10+1", [milk], buyQty=10, freeQty=1).status_code == 200
    r = _bill(client, h, cid, [(milk, 10)])
    assert r.status_code == 422
    assert r.json()["params"]["lines"][0]["short"] == "1.000"
    assert _levels(client, h, milk)["godown"] == "14.000"
