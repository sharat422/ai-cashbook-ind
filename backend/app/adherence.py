"""Beat adherence, productive calls and strike rate (W3) — worked out here from
the visits and the beats' shop lists, never from totals a phone sends.

  planned     the shops on each beat that runs that weekday, for whoever is
              assigned to it that day (primary or helper)
  visited     planned shops with a 'visited' outcome by that person that day
              (their latest visit to the shop on that beat counts)
  ordered     of those, 'visited — ordered'
  adherence   visited ÷ planned    productive   ordered ÷ visited
  strike      ordered ÷ planned    (0% when there's nothing to divide by)

The shop list is the beat's current one; assignments keep their history."""

from __future__ import annotations

import io
from collections import Counter, defaultdict
from datetime import date, timedelta
from decimal import Decimal

from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from .calc import today_iso
from . import visit_location as vl
from .models import Beat, BeatAssignment, BeatRetailer, Business, BusinessMember, Customer, User, Visit
from .statements import _Pdf

NOT_VISITED_REASONS = ("shop_closed", "no_time", "owner_away", "refused")  # anything else: other
NO_ORDER_REASONS = ("stock_enough", "price_issue", "owner_away", "order_later", "refused")


def pct(n: int, d: int) -> str:
    """"64", "66.7" — and "0" when there's nothing to divide by (never blank)."""
    if not d:
        return "0"
    p = (Decimal(n) * 100 / Decimal(d)).quantize(Decimal("0.1"))
    return f"{p:f}".rstrip("0").rstrip(".") if "." in f"{p:f}" else f"{p:f}"


def stats(planned: int, visited: int, ordered: int) -> dict:
    return {"planned": planned, "visited": visited, "ordered": ordered,
            "adherence": pct(visited, planned), "productive": pct(ordered, visited), "strike": pct(ordered, planned)}


def from_outcomes(outcomes: list[str | None]) -> dict:
    """A beat's day so far, from each planned shop's latest outcome (None: not yet)."""
    visited = sum(1 for o in outcomes if o in ("visited_ordered", "visited_no_order"))
    return stats(len(outcomes), visited, sum(1 for o in outcomes if o == "visited_ordered"))


def week_of(day: str) -> str:
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()


def _days(start: str, end: str) -> list[str]:
    d, last = date.fromisoformat(start), date.fromisoformat(end)
    out = []
    while d <= last:
        out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def _reason(outcome: str, reason: str | None) -> str | None:
    if outcome == "not_visited":
        return reason if reason in NOT_VISITED_REASONS else "other"
    if outcome == "visited_no_order":
        return reason if reason in NO_ORDER_REASONS else "other"
    return None


def compute(db: Session, business: Business, start: str, end: str) -> dict:
    """{(user_id, day): {beat_id: {customer_id: outcome | None}}} for planned
    shops, and the reasons recorded: ({...}, {user_id: {"notVisited": Counter, "noOrder": Counter}})."""
    today = today_iso()
    end = min(end, today)  # days still to come aren't planned yet
    beats = {b.id: b for b in db.scalars(select(Beat).where(Beat.business_id == business.id))}
    shops: dict[str, list[str]] = defaultdict(list)
    for r in db.scalars(select(BeatRetailer).where(BeatRetailer.beat_id.in_(list(beats))).order_by(BeatRetailer.visit_order)):
        shops[r.beat_id].append(r.customer_id)
    assigned = db.scalars(select(BeatAssignment).where(BeatAssignment.beat_id.in_(list(beats)))).all()

    plan: dict[tuple[str, str], dict[str, dict[str, str | None]]] = defaultdict(dict)
    for day in (_days(start, end) if start <= end else []):
        weekday = str(date.fromisoformat(day).weekday())
        for a in assigned:
            b = beats[a.beat_id]
            runs = weekday in b.weekdays.split(",") and b.created_at[:10] <= day \
                and not (b.deleted_at and b.deleted_at[:10] <= day)
            if runs and a.valid_from <= day and (a.valid_to is None or a.valid_to >= day):
                plan[(a.user_id, day)][b.id] = {c: None for c in shops[b.id]}

    reasons: dict[str, dict[str, Counter]] = defaultdict(lambda: {"notVisited": Counter(), "noOrder": Counter()})
    after = (date.fromisoformat(end) + timedelta(days=1)).isoformat() if start <= end else start
    visits = db.scalars(select(Visit).where(Visit.business_id == business.id, Visit.visited_at >= start,
                                            Visit.visited_at < after).order_by(Visit.visited_at, Visit.created_at, Visit.id)).all()
    final: dict[tuple[str, str, str, str], Visit] = {}
    for v in visits:  # oldest first: the latest outcome for a shop that day wins
        day = v.visited_at[:10]
        shopsday = plan.get((v.user_id, day), {}).get(v.beat_id)
        if shopsday is not None and v.customer_id in shopsday:
            shopsday[v.customer_id] = v.outcome
            final[(v.user_id, day, v.beat_id, v.customer_id)] = v
    for v in final.values():  # each planned shop's reason counts once a day
        if key := _reason(v.outcome, v.reason):
            reasons[v.user_id]["notVisited" if v.outcome == "not_visited" else "noOrder"][key] += 1
    return {"plan": plan, "reasons": reasons}


def _sum(cells: list[dict[str, str | None]]) -> dict:
    outcomes = [o for shops in cells for o in shops.values()]
    return from_outcomes(outcomes)


def report(db: Session, business: Business, week: str) -> dict:
    """Per salesman: this week and last week, each day of this week, each beat,
    and the reasons given this week. Weeks run Monday to Sunday."""
    this_from = week_of(week)
    this_to = (date.fromisoformat(this_from) + timedelta(days=6)).isoformat()
    last_from = (date.fromisoformat(this_from) - timedelta(days=7)).isoformat()
    last_to = (date.fromisoformat(this_from) - timedelta(days=1)).isoformat()
    now, before = compute(db, business, this_from, this_to), compute(db, business, last_from, last_to)
    users = sorted({u for u, _ in now["plan"]} | {u for u, _ in before["plan"]})
    names = dict(db.execute(select(User.id, User.mobile).where(User.id.in_(users))).all()) if users else {}
    names.update({uid: n for uid, n in db.execute(select(BusinessMember.user_id, BusinessMember.display_name).where(
        BusinessMember.business_id == business.id, BusinessMember.user_id.in_(users))).all() if n})
    beat_names = {b.id: b.name for b in db.scalars(select(Beat).where(Beat.business_id == business.id))}

    def of(c: dict, user: str) -> list[tuple[str, dict]]:
        return [(day, beats) for (u, day), beats in c["plan"].items() if u == user]

    located = _located(db, business, this_from, this_to, beat_names)
    salesmen = []
    for u in users:
        mine_now, mine_before = of(now, u), of(before, u)
        beat_ids = sorted({b for _, bs in mine_now + mine_before for b in bs}, key=lambda b: beat_names.get(b, "").lower())
        r = now["reasons"].get(u, {"notVisited": Counter(), "noOrder": Counter()})
        salesmen.append({
            "userId": u, "name": names.get(u, ""),
            "thisWeek": _sum([s for _, bs in mine_now for s in bs.values()]),
            "lastWeek": _sum([s for _, bs in mine_before for s in bs.values()]),
            "days": [{"date": day, **_sum(list(bs.values()))} for day, bs in sorted(mine_now)],
            "beats": [{"beatId": b, "beatName": beat_names.get(b, ""),
                       "thisWeek": _sum([bs[b] for _, bs in mine_now if b in bs]),
                       "lastWeek": _sum([bs[b] for _, bs in mine_before if b in bs])} for b in beat_ids],
            "reasons": {"notVisited": dict(r["notVisited"].most_common()), "noOrder": dict(r["noOrder"].most_common())},
            # W7: where each visit was saved — a flag only (empty when the business doesn't record location).
            "visitLocations": located.get(u, []),
        })
    salesmen.sort(key=lambda s: s["name"].lower())
    return {
        "thisWeek": {"from": this_from, "to": this_to}, "lastWeek": {"from": last_from, "to": last_to},
        "salesmen": salesmen,
        "total": {"thisWeek": _sum([s for bs in now["plan"].values() for s in bs.values()]),
                  "lastWeek": _sum([s for bs in before["plan"].values() for s in bs.values()])},
    }


def _located(db: Session, business: Business, start: str, end: str, beat_names: dict[str, str]) -> dict[str, list[dict]]:
    """W7: {user_id: [visit with its location flag]} for the visits saved with the setting on."""
    after = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
    rows = db.execute(select(Visit, Customer.full_name, Customer.shop_location)
                      .join(Customer, Visit.customer_id == Customer.id)
                      .where(Visit.business_id == business.id, Visit.visited_at >= start, Visit.visited_at < after,
                             (Visit.location.is_not(None)) | (Visit.location_missing.is_not(None)))
                      .order_by(Visit.visited_at, Visit.created_at, Visit.id)).all()
    out: dict[str, list[dict]] = defaultdict(list)
    for v, name, shop in rows:
        out[v.user_id or ""].append({"visitId": v.id, "visitedAt": v.visited_at, "customerName": name,
                                     "beatName": beat_names.get(v.beat_id, ""), "outcome": v.outcome,
                                     **vl.flag(v.location, v.location_missing, shop)})
    return out


# ------------------------------------------------------------------ files

REASON_LABEL = {"shop_closed": "Shop closed", "no_time": "Ran out of time", "owner_away": "Owner not there",
                "refused": "Retailer refused",
                "stock_enough": "Has enough stock", "price_issue": "Price issue", "order_later": "Will order later",
                "other": "Other"}
HEAD = ["Planned", "Visited", "Ordered", "Adherence %", "Productive %", "Strike %"]


def _cells(s: dict) -> list:
    return [s["planned"], s["visited"], s["ordered"], float(s["adherence"]), float(s["productive"]), float(s["strike"])]


def render_xlsx(business: Business, r: dict) -> bytes:
    """The same numbers as the screen: one row per salesman, per beat and per day."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Salesmen"
    title = [f"Beat adherence: {business.business_name}",
             f"This week {r['thisWeek']['from']} to {r['thisWeek']['to']} · last week {r['lastWeek']['from']} to {r['lastWeek']['to']}"]
    for line in title:
        ws.append([line])
    ws.append([])
    ws.append(["Salesman"] + [f"This week: {h}" for h in HEAD] + [f"Last week: {h}" for h in HEAD])
    for s in r["salesmen"]:
        ws.append([s["name"]] + _cells(s["thisWeek"]) + _cells(s["lastWeek"]))
    ws.append(["Total"] + _cells(r["total"]["thisWeek"]) + _cells(r["total"]["lastWeek"]))
    ws.column_dimensions["A"].width = 28

    beats = wb.create_sheet("Beats")
    beats.append(["Salesman", "Beat"] + [f"This week: {h}" for h in HEAD] + [f"Last week: {h}" for h in HEAD])
    for s in r["salesmen"]:
        for b in s["beats"]:
            beats.append([s["name"], b["beatName"]] + _cells(b["thisWeek"]) + _cells(b["lastWeek"]))
    days = wb.create_sheet("Days")
    days.append(["Salesman", "Date"] + HEAD)
    for s in r["salesmen"]:
        for d in s["days"]:
            days.append([s["name"], d["date"]] + _cells(d))
    why = wb.create_sheet("Reasons")
    why.append(["Salesman", "Outcome", "Reason", "Count (this week)"])
    for s in r["salesmen"]:
        for kind, label in (("notVisited", "Not visited"), ("noOrder", "Visited, no order")):
            for code, n in s["reasons"][kind].items():
                why.append([s["name"], label, REASON_LABEL.get(code, code), n])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def render_pdf(business: Business, r: dict) -> bytes:
    pdf = _Pdf()
    pdf.add_page()
    pdf.set_font("Noto", "B", 14)
    pdf.cell(0, 8, f"Beat adherence: {business.business_name}", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Noto", "", 9)
    pdf.cell(0, 5, f"This week {r['thisWeek']['from']} to {r['thisWeek']['to']} · last week "
                   f"{r['lastWeek']['from']} to {r['lastWeek']['to']}", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)
    cols = [("", 46, "L"), ("Week", 22, "L"), ("Planned", 18, "R"), ("Visited", 18, "R"), ("Ordered", 18, "R"),
            ("Adherence", 22, "R"), ("Productive", 22, "R"), ("Strike", 20, "R")]

    def row(cells: list[str], bold: bool = False) -> None:
        if pdf.get_y() > 275:
            pdf.add_page()
        pdf.set_font("Noto", "B" if bold else "", 8.5)
        for (_, w, align), text in zip(cols, cells):
            pdf.cell(w, 6, text, border="B", align=align)
        pdf.ln(6)

    def line(name: str, week: str, s: dict, bold: bool = False) -> None:
        row([name, week, str(s["planned"]), str(s["visited"]), str(s["ordered"]),
             f"{s['adherence']}%", f"{s['productive']}%", f"{s['strike']}%"], bold)

    row([c for c, _, _ in cols], bold=True)
    for s in r["salesmen"]:
        line(s["name"], "This", s["thisWeek"], bold=True)
        line("", "Last", s["lastWeek"])
        for b in s["beats"]:
            line(f"  {b['beatName']}", "This", b["thisWeek"])
        why = [f"{REASON_LABEL.get(c, c)} {n}" for kind in ("notVisited", "noOrder") for c, n in s["reasons"][kind].items()]
        if why:
            pdf.set_font("Noto", "", 7.5)
            pdf.multi_cell(0, 4, "Reasons this week: " + " · ".join(why), new_x="LMARGIN", new_y="NEXT")
    line("Total", "This", r["total"]["thisWeek"], bold=True)
    line("", "Last", r["total"]["lastWeek"])
    pdf.ln(3)
    pdf.set_font("Noto", "", 7.5)
    pdf.multi_cell(0, 4, "Adherence = visited ÷ planned shops; productive = ordered ÷ visited; strike = ordered ÷ "
                         "planned. Planned: the shops on each beat on the days it runs, for whoever was assigned.")
    return bytes(pdf.output())
