"""W3: beat adherence (visited ÷ planned), productive calls (ordered ÷ visited)
and strike rate (ordered ÷ planned), worked out on the server from the visits
and the beat's shops — on the beat list (today so far) and in the weekly report."""

import io
from datetime import date

from openpyxl import load_workbook

from conftest import today_iso
from helpers import add_customer
from test_beats import _beat
from test_stock import API, _team

TODAY = [date.fromisoformat(today_iso()).weekday()]  # a beat that runs today only


def _visit(client, headers, beat, cid, key, outcome, reason=None):
    r = client.post(f"{API}/visits", headers=headers, json={
        "clientId": key, "beatId": beat, "customerId": cid, "outcome": outcome, **({"reason": reason} if reason else {})})
    assert r.status_code == 200, r.text


def _report(client, headers, **q):
    r = client.get(f"{API}/reports/beat-adherence", headers=headers, params=q)
    assert r.status_code == 200, r.text
    return r.json()


def _rates(s):
    return (s["planned"], s["visited"], s["ordered"], s["adherence"], s["productive"], s["strike"])


def test_50_planned_32_visited_24_ordered_is_64_75_48_on_the_beat_and_in_the_report(make_user, client):
    owner, [(ravi_id, ravi), (sita_id, _)] = _team(make_user, client, "staff", "staff")
    shops = [add_customer(client, owner.headers, full_name=f"Shop {i:02}")["id"] for i in range(50)]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=shops, weekdays=TODAY)
    _beat(client, owner, "South", user_id=sita_id, customers=shops[:5], weekdays=TODAY)  # Sita visits nobody

    for i, cid in enumerate(shops[:24]):
        _visit(client, ravi, beat["id"], cid, f"o{i}", "visited_ordered")
    for i, cid in enumerate(shops[24:32]):
        _visit(client, ravi, beat["id"], cid, f"n{i}", "visited_no_order", "stock_enough" if i < 5 else "price_issue")
    for i, cid in enumerate(shops[32:40]):
        _visit(client, ravi, beat["id"], cid, f"x{i}", "not_visited", "shop_closed" if i < 6 else "Road blocked")
    # A shop first marked "no order", then ordered on a second call: counted once, as ordered.
    _visit(client, ravi, beat["id"], shops[40], "late-1", "visited_no_order", "order_later")
    _visit(client, ravi, beat["id"], shops[0], "again", "visited_ordered")

    # The beat list: today so far, from the server.
    [north] = [b for b in client.get(f"{API}/beats/today", headers=ravi).json() if b["id"] == beat["id"]]
    assert _rates(north["progress"]) == (50, 33, 24, "66", "72.7", "48")
    # Without the 41st shop it's exactly the 32 / 24 of the brief.
    _visit(client, ravi, beat["id"], shops[40], "late-2", "not_visited", "no_time")
    [north] = [b for b in client.get(f"{API}/beats/today", headers=ravi).json() if b["id"] == beat["id"]]
    assert _rates(north["progress"]) == (50, 32, 24, "64", "75", "48")

    r = _report(client, owner.headers)
    by = {s["userId"]: s for s in r["salesmen"]}
    assert _rates(by[ravi_id]["thisWeek"]) == (50, 32, 24, "64", "75", "48")
    assert [_rates(d) for d in by[ravi_id]["days"]] == [(50, 32, 24, "64", "75", "48")]
    assert [(b["beatName"], _rates(b["thisWeek"])) for b in by[ravi_id]["beats"]] == [("North", (50, 32, 24, "64", "75", "48"))]
    assert _rates(by[ravi_id]["lastWeek"]) == (0, 0, 0, "0", "0", "0")  # nothing planned: 0%, not blank
    # Zero visits: 0%, not blank and not an error.
    assert _rates(by[sita_id]["thisWeek"]) == (5, 0, 0, "0", "0", "0")
    # Reasons: each shop's final outcome, counted once.
    assert by[ravi_id]["reasons"] == {"notVisited": {"shop_closed": 6, "other": 2, "no_time": 1},
                                      "noOrder": {"stock_enough": 5, "price_issue": 3}}

    # The Excel has the same numbers as the screen.
    x = client.get(f"{API}/reports/beat-adherence.xlsx", headers=owner.headers)
    assert x.status_code == 200
    wb = load_workbook(io.BytesIO(x.content))
    rows = {row[0]: row for row in wb["Salesmen"].iter_rows(min_row=4, values_only=True) if row[0]}
    ravi_name = by[ravi_id]["name"]
    assert list(rows[ravi_name][1:7]) == [50, 32, 24, 64, 75, 48]
    assert list(rows[by[sita_id]["name"]][1:7]) == [5, 0, 0, 0, 0, 0]
    reasons = [row for row in wb["Reasons"].iter_rows(min_row=2, values_only=True) if row[0] == ravi_name]
    assert ("Not visited", "Shop closed", 6) in [r[1:] for r in reasons]
    pdf = client.get(f"{API}/reports/beat-adherence.pdf", headers=owner.headers)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")

    # The owner and accountant read it; staff don't.
    assert client.get(f"{API}/reports/beat-adherence", headers=ravi).status_code == 403


def test_last_week_and_this_week_are_separate(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    shop = add_customer(client, owner.headers)["id"]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=[shop], weekdays=TODAY)
    _visit(client, ravi, beat["id"], shop, "v1", "visited_ordered")
    this_week = _report(client, owner.headers)
    assert _rates(this_week["salesmen"][0]["thisWeek"]) == (1, 1, 1, "100", "100", "100")
    # Looking at last week, this week's visit is "last week" in a week's time — and not in last week now.
    earlier = _report(client, owner.headers, weekOf=this_week["lastWeek"]["from"])
    assert earlier["thisWeek"]["from"] == this_week["lastWeek"]["from"]
    assert earlier["salesmen"] == []  # the beat didn't exist yet: nothing planned, nobody listed


def test_retailer_refused_is_counted_as_its_own_reason(make_user, client):
    owner, [(ravi_id, ravi)] = _team(make_user, client, "staff")
    shops = [add_customer(client, owner.headers)["id"] for _ in range(3)]
    beat = _beat(client, owner, "North", user_id=ravi_id, customers=shops, weekdays=TODAY)
    _visit(client, ravi, beat["id"], shops[0], "r1", "not_visited", "refused")
    _visit(client, ravi, beat["id"], shops[1], "r2", "visited_no_order", "refused")
    [s] = _report(client, owner.headers)["salesmen"]
    assert s["reasons"] == {"notVisited": {"refused": 1}, "noOrder": {"refused": 1}}
    x = load_workbook(io.BytesIO(client.get(f"{API}/reports/beat-adherence.xlsx", headers=owner.headers).content))
    rows = [r[1:] for r in x["Reasons"].iter_rows(min_row=2, values_only=True)]
    assert ("Not visited", "Retailer refused", 1) in rows and ("Visited, no order", "Retailer refused", 1) in rows


def test_exact_visit_ties_agree_across_beat_and_report(make_user, client):
    from app.database import SessionLocal
    from app.models import Visit

    owner, [(uid, rep)] = _team(make_user, client, "staff")
    cid = add_customer(client, owner.headers, full_name="Tie shop")["id"]
    beat = _beat(client, owner, "Tie route", user_id=uid, customers=[cid], weekdays=TODAY)
    _visit(client, rep, beat["id"], cid, "tie-first", "visited_ordered")
    _visit(client, rep, beat["id"], cid, "tie-second", "not_visited", "shop_closed")
    with SessionLocal() as db:
        rows = db.query(Visit).filter_by(beat_id=beat["id"]).all()
        assert len(rows) == 2
        for v in rows:
            # Reverse insertion order for the final tie break.
            v.id = ("z" if v.outcome == "visited_ordered" else "a") + v.id[1:]
            v.visited_at = today_iso() + "T00:00:00+05:30"
            v.created_at = "2026-01-01T00:00:00+00:00"
        db.commit()
    [route] = client.get(f"{API}/beats/today", headers=rep).json()
    person = next(s for s in _report(client, owner.headers)["salesmen"] if s["userId"] == uid)
    assert _rates(route["progress"]) == _rates(person["thisWeek"]) == (1, 1, 1, "100", "100", "100")
