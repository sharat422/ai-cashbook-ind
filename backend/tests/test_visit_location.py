"""W7: visit location — owner opt-in, read once when a visit is saved. Off: no
location at all. On: the reading (or why there isn't one) is kept with the
visit and the beat report flags it against the shop's saved location. Only the
owner and accountant ever see it."""

import json

from sqlalchemy import select

from app import visit_location as vl
from app.database import SessionLocal
from app.models import Visit
from helpers import add_customer
from test_beats import _beat, _team, _visit

API = "/api/v1"
SHOP = {"lat": 17.385, "lng": 78.4867, "accuracy": 15}
AT_SHOP = {"lat": 17.38527, "lng": 78.4867, "accuracy": 10, "capturedAt": "2026-12-06T10:15:00+05:30"}  # ~30 m
TWO_KM = {"lat": 17.403, "lng": 78.4867, "accuracy": 10}


def _stored(client_id):
    with SessionLocal() as s:
        v = s.scalars(select(Visit).where(Visit.client_id == client_id)).one()
        return (json.loads(v.location) if v.location else None), v.location_missing


def _report(client, headers):
    return client.get(f"{API}/reports/beat-adherence", headers=headers)


def test_off_by_default_stores_no_location(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    shop = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[shop])
    assert client.get(f"{API}/beats/{beat['id']}", headers=ravi).json()["record_location"] is False

    r = _visit(client, ravi, beat["id"], shop, "off-1", location=AT_SHOP, reason="stock_enough")
    assert r.status_code == 200, r.text
    assert _stored("off-1") == (None, None)  # sent or not, nothing is kept
    assert client.post(f"{API}/customers/{shop}/shop-location", headers=ravi, json=SHOP).json()["code"] == \
        "visit_location_off"
    assert all(s["visitLocations"] == [] for s in _report(client, owner.headers).json()["salesmen"])


def test_on_a_visit_keeps_where_it_was_saved_and_the_report_flags_it(make_user, client):
    owner, [(ravi_id, ravi), (_, acct)] = _team(make_user, client, "staff", "accountant")
    gupta = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    new_shop = add_customer(client, owner.headers, full_name="New Shop")["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[gupta, new_shop])

    # Only the owner turns it on.
    assert client.patch(f"{API}/businesses/me", headers=ravi, json={"recordVisitLocation": True}).status_code == 403
    r = client.patch(f"{API}/businesses/me", headers=owner.headers, json={"recordVisitLocation": True})
    assert r.status_code == 200 and r.json()["recordVisitLocation"] is True

    # The shop's location: staff set it once, standing there; a rough reading is refused; the owner can change it.
    assert client.post(f"{API}/customers/{gupta}/shop-location", headers=ravi, json={**SHOP, "accuracy": 400}).json()["code"] == \
        "location_rough"
    assert client.post(f"{API}/customers/{gupta}/shop-location", headers=ravi, json=SHOP).status_code == 200
    assert client.post(f"{API}/customers/{gupta}/shop-location", headers=ravi, json=TWO_KM).json()["code"] == \
        "shop_location_saved"
    assert client.post(f"{API}/customers/{gupta}/shop-location", headers=owner.headers, json=SHOP).status_code == 200
    day = client.get(f"{API}/beats/{beat['id']}", headers=ravi).json()
    assert day["record_location"] is True
    assert [(x["full_name"], x["shop_location_saved"]) for x in day["retailers"]] == [("Gupta Stores", True), ("New Shop", False)]
    assert "17.38" not in json.dumps(day)  # staff never get coordinates back

    # Visits: at the shop, 2 km away, location denied, a rough reading, an older app, a shop with no saved location.
    r = _visit(client, ravi, beat["id"], gupta, "on-1", location=AT_SHOP, reason="stock_enough")
    assert r.status_code == 200 and "location" not in r.json()
    assert _stored("on-1") == ({"lat": 17.38527, "lng": 78.4867, "accuracy": 10, "at": "2026-12-06T10:15:00+05:30"}, None)
    _visit(client, ravi, beat["id"], gupta, "on-2", location=TWO_KM, reason="stock_enough")
    r = _visit(client, ravi, beat["id"], gupta, "on-3", locationMissing="denied", reason="stock_enough")
    assert r.status_code == 200, r.text  # still saved
    assert _stored("on-3") == (None, "denied")
    _visit(client, ravi, beat["id"], gupta, "on-4", location={**AT_SHOP, "accuracy": 900}, reason="stock_enough")
    _visit(client, ravi, beat["id"], gupta, "on-5", reason="stock_enough")
    _visit(client, ravi, beat["id"], new_shop, "on-6", location=AT_SHOP, reason="stock_enough")
    assert _stored("on-4") == (None, "imprecise") and _stored("on-5") == (None, "not_sent")
    assert "location" not in json.dumps(client.get(f"{API}/visits", headers=ravi).json())

    [ravi_row] = _report(client, owner.headers).json()["salesmen"]
    flags = [(v["customerName"], v["flag"], v.get("reason"), v.get("metres")) for v in ravi_row["visitLocations"]]
    assert flags == [("Gupta Stores", "at_outlet", None, 30), ("Gupta Stores", "elsewhere", None, 2002),
                     ("Gupta Stores", "not_captured", "denied", None), ("Gupta Stores", "not_captured", "imprecise", None),
                     ("Gupta Stores", "not_captured", "not_sent", None), ("New Shop", "no_shop_location", None, None)]
    assert "lat" not in json.dumps(ravi_row)  # a flag only, even for the owner
    assert _report(client, acct).json()["salesmen"][0]["visitLocations"] == ravi_row["visitLocations"]
    assert _report(client, ravi).status_code == 403  # never other staff (nor the salesman)


def test_staff_stay_on_their_own_beats(make_user, client):
    owner, [(ravi_id, ravi), (sita_id, _)] = _team(make_user, client, "staff", "staff")
    client.patch(f"{API}/businesses/me", headers=owner.headers, json={"recordVisitLocation": True})
    theirs = add_customer(client, owner.headers, full_name="Other Shop")["id"]
    other = _beat(client, owner, "South", user_id=sita_id, customers=[theirs])
    _beat(client, owner, "North", user_id=ravi_id)
    assert client.get(f"{API}/beats/{other['id']}", headers=ravi).status_code == 403
    assert client.post(f"{API}/customers/{theirs}/shop-location", headers=ravi, json=SHOP).status_code == 403


def test_the_distance_and_the_radius():
    assert round(vl.distance_m(SHOP, TWO_KM)) == 2002
    shop = json.dumps(SHOP)
    at = lambda m, acc=0: json.dumps({**SHOP, "lat": SHOP["lat"] + m / 111_195, "accuracy": acc})  # noqa: E731
    assert vl.flag(at(99), None, shop)["flag"] == "at_outlet"
    assert vl.flag(at(130), None, shop)["flag"] == "elsewhere"
    assert vl.flag(at(130, acc=40), None, shop)["flag"] == "at_outlet"  # within the reading's own accuracy
    assert vl.flag(None, None, shop) is None  # saved with the setting off: no flag


def test_equal_visit_times_follow_recording_order(make_user, client):
    from conftest import today_iso

    owner, [(uid, rep)] = _team(make_user, client, "staff")
    shop = add_customer(client, owner.headers)["id"]
    beat = _beat(client, owner, "North", user_id=uid, customers=[shop])
    assert client.patch(f"{API}/businesses/me", headers=owner.headers,
                        json={"recordVisitLocation": True}).status_code == 200
    expected = ["timeout", "denied", "unavailable"]
    for i, reason in enumerate(expected):
        response = _visit(client, rep, beat["id"], shop, f"tied-{i}", locationMissing=reason,
                          visitedAt=today_iso() + "T00:00:00+05:30", reason="stock_enough")
        assert response.status_code == 200, response.text
    [row] = _report(client, owner.headers).json()["salesmen"]
    assert [item["reason"] for item in row["visitLocations"]] == expected
