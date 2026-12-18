from concurrent.futures import ThreadPoolExecutor
import csv
import io
import json
from threading import Barrier

from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy import select

from app.database import SessionLocal
from app.models import Bill, StockMove
from app.routers import customers
from conftest import today_iso, _login
from test_batches import _expired_purchase
from test_credit_notes import _note
from test_gst import _book
from test_rbac import _add_member
from test_stock import _transfer

import pytest

from app.config import settings
from helpers import add_customer
from test_gst import API, KA, _gst_owner, _sale
from test_schemes import _item, _stock


@pytest.fixture
def shop(make_user, client, monkeypatch):
    monkeypatch.setattr(settings, "gst_stock_enabled", True)
    owner = _gst_owner(make_user, client)
    headers = owner.headers
    cid = add_customer(client, headers)["id"]
    item = _item(client, headers, "Soap", opening=100)
    return headers, cid, item


def sell(client, shop, key="offline", **opts):
    headers, cid, item = shop
    return _sale(client, headers, cid, key, item_id=item, customer_gstin=KA,
                 uqc=opts.pop("uqc", "PCS"), location=opts.pop("location", "godown"), **opts)


def balance(client, shop):
    return _stock(client, shop[0], shop[2])["godown"]


def test_invoice_moves_stock_exactly_once(client, shop):
    headers, cid, _ = shop
    first = sell(client, shop)
    assert first.status_code == 200, first.text
    assert balance(client, shop) == "90.000"
    assert sell(client, shop).json()["id"] == first.json()["id"]
    assert balance(client, shop) == "90.000"
    entries = client.get(f"{API}/customers/{cid}/ledger", headers=headers).json()
    assert [e["id"] for e in entries] == [first.json()["id"]]


def test_return_discount_and_retry(client, shop):
    h, _, _ = shop
    invoice = sell(client, shop).json()["id"]
    for _ in range(2):
        r = _note(client, h, invoice, "goods", 200, quantity="2")
        assert r.status_code == 200, r.text
        assert balance(client, shop) == "92.000"
    assert _note(client, h, invoice, "value", 50, reason="discount").status_code == 200
    assert _note(client, h, invoice, "excess", 10, quantity=9).status_code == 422
    assert _note(client, h, invoice, "missing", 10).status_code == 422
    assert balance(client, shop) == "92.000"


def test_draft_issue_and_cancellation(client, shop):
    h, cid, _ = shop
    invoice = sell(client, shop, draft="true").json()["id"]
    assert balance(client, shop) == "100.000"
    for action, expected in [("issue", "90.000"), ("cancel", "100.000")]:
        for _ in range(2):
            r = client.post(f"{API}/customers/{cid}/ledger/{invoice}/{action}", headers=h)
            assert r.status_code == 200, r.text
            assert balance(client, shop) == expected


def test_cash_and_exports(client, shop):
    h, cid, item = shop
    for _ in range(2):
        inv = sell(client, shop, "a" * 80, paid_now="true", price_includes_gst="true", amount="118.01").json()
    assert float(inv["amount"]) == 118.01
    entries = client.get(f"{API}/customers/{cid}/ledger", headers=h).json()
    assert len(entries) == 2 and sum(e.get("paid_entry_id") == inv["id"] for e in entries) == 1
    wb = load_workbook(io.BytesIO(_book(client, h, "gstr1.xlsx").content))
    assert sum(row[2].value == inv["invoice_number"] for row in wb["b2b"].rows) == 1
    tally = _book(client, h, "tally-export.csv").content.decode("utf-8-sig")
    assert [r["Bill Reference"] for r in csv.DictReader(io.StringIO(tally))] == [inv["invoice_number"]]
    with SessionLocal() as db:
        assert not db.scalar(select(Bill.id).where(Bill.customer_id == cid))
        assert len(db.scalars(select(StockMove).where(StockMove.item_id == item, StockMove.kind == "sale")).all()) == 1


def test_last_stock_race(client, shop):
    barrier = Barrier(2)

    def attempt(i):
        barrier.wait(timeout=10)
        return sell(client, shop, f"race-{i}", quantity="100").status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(attempt, range(2))) == [200, 422]
    assert balance(client, shop) == "0.000"


def test_failure_after_stock_rolls_everything_back(client, shop, monkeypatch):
    h, cid, _ = shop

    def fail(*args):
        raise HTTPException(409, "Synthetic posting failure")

    with monkeypatch.context() as patch:
        patch.setattr(customers, "recompute_customer", fail)
        assert sell(client, shop, paid_now="true").status_code == 409
    assert balance(client, shop) == "100.000"
    assert client.get(f"{API}/customers/{cid}/ledger", headers=h).json() == []
    assert sell(client, shop).json()["invoice_number"].endswith("/00001")


def test_disabled_preserves_history(client, shop, monkeypatch):
    monkeypatch.setattr(settings, "gst_stock_enabled", False)
    old = sell(client, shop).json()
    monkeypatch.setattr(settings, "gst_stock_enabled", True)
    assert sell(client, shop).json()["id"] == old["id"]
    assert balance(client, shop) == "100.000"


def test_reject_invalid_sources_and_expired_stock(client, shop, make_user):
    h, cid, item = shop
    foreign = _item(client, make_user().headers, "Foreign")
    assert sell(client, (h, cid, foreign)).status_code == 404
    for opts in (dict(uqc="BAG"), dict(location="truck"), dict(quantity="1.0001"),
                 dict(discount="1"), dict(free_qty="1"), dict(scheme_id="fake")):
        assert sell(client, shop, **opts).status_code == 422
    _expired_purchase(client, h, item)
    assert sell(client, shop, quantity="101").status_code == 422
    assert balance(client, shop) == "104.000"


def test_staff_van_and_foreign_van(client, shop):
    h, cid, item = shop
    mobile = "7" + str(int(item[:10], 16) % 10**9).zfill(9)
    uid = _add_member(client, h, mobile, "staff")["user_id"]
    staff = _login(client, mobile)
    assert _transfer(client, h, item, 10, uid).status_code == 200
    mine = (staff, cid, item)
    assert sell(client, mine).status_code == 403
    assert sell(client, mine, location="van", van_user_id="other").status_code == 403
    assert sell(client, mine, location="van", van_user_id=uid).status_code == 200
    assert sell(client, mine, "empty", location="van").status_code == 422
    assert balance(client, shop) == "90.000"


def test_multiline_shortage_and_line_return(client, shop):
    h, _, item = shop
    second = _item(client, h, "Second", opening=1)
    line = dict(amount="50", quantity="2", hsn="3401", rate="18", uqc="PCS")
    rows = [dict(line, item_id=item), dict(line, item_id=second)]
    assert sell(client, shop, lines=json.dumps(rows)).status_code == 422
    assert balance(client, shop) == "100.000"
    rows[1]["quantity"] = "1"
    invoice = sell(client, shop, lines=json.dumps(rows)).json()["id"]
    assert balance(client, shop) == "98.000"
    assert _note(client, h, invoice, "line2", 50, line=2, quantity=1).status_code == 200
    assert _stock(client, h, second)["godown"] == "1.000"
    assert balance(client, shop) == "98.000"


@pytest.mark.parametrize("kind", ["service", "product"])
def test_untracked_catalogue_still_invoices(client, shop, kind):
    h, cid, _ = shop
    item = client.post(f"{API}/items", headers=h, json={
        "name": "Other", "type": kind, "unit": "pcs", "track_stock": False}).json()["id"]
    assert _sale(client, h, cid, "other", item_id=item, uqc="PCS").status_code == 200
    with SessionLocal() as db:
        assert not db.scalar(select(StockMove.id).where(StockMove.item_id == item))


def test_draft_rechecked_and_edited(client, shop):
    h, cid, item = shop
    invoice = sell(client, shop, draft="true").json()["id"]
    url = f"{API}/customers/{cid}/ledger/{invoice}"
    assert sell(client, shop, "another", quantity="99").status_code == 200
    assert client.post(url + "/issue", headers=h).status_code == 422
    assert balance(client, shop) == "1.000"
    edit = client.put(url, headers=h, data={"amount": "10", "gst_rate": "18", "date": today_iso(),
                      "hsn_code": "3401", "quantity": "1", "uqc": "PCS", "location": "godown", "item_id": item})
    assert edit.status_code == 200, edit.text
    assert client.post(url + "/issue", headers=h).status_code == 200
    assert balance(client, shop) == "0.000"


def test_active_scheme_fails_closed(client, shop):
    from test_schemes import _scheme
    h, cid, item = shop
    assert _scheme(client, h, "10 plus one", [item], buyQty=10, freeQty=1).status_code == 200
    assert sell(client, shop).status_code == 422
    assert balance(client, shop) == "100.000"
    assert client.get(f"{API}/customers/{cid}/ledger", headers=h).json() == []


def test_number_failure_does_not_post(client, shop, monkeypatch):
    h, cid, _ = shop

    def fail(*args):
        raise HTTPException(409, "Synthetic numbering failure")

    monkeypatch.setattr(customers, "_issue_invoice_number", fail)
    assert sell(client, shop).status_code == 409
    assert balance(client, shop) == "100.000"
    assert client.get(f"{API}/customers/{cid}/ledger", headers=h).json() == []


def test_valid_batch_return_and_disabled_reversal(client, shop, monkeypatch):
    from test_batches import _in
    from test_stock import _move
    from app.models import StockBatch

    h, cid, item = shop
    assert _move(client, h, item, "purchase", 12, batch="A", expiry=_in(5)).status_code == 200
    invoice = sell(client, shop).json()["id"]
    with SessionLocal() as db:
        assert db.scalar(select(StockBatch.qty).where(StockBatch.item_id == item)) == 2
    monkeypatch.setattr(settings, "gst_stock_enabled", False)
    assert _note(client, h, invoice, "return", 200, quantity=2).status_code == 200
    with SessionLocal() as db:
        assert db.scalar(select(StockBatch.qty).where(StockBatch.item_id == item)) == 4
    assert balance(client, shop) == "104.000"
