"""Mark received used to save a UPI payment with the payment request's own SCB…
reference instead of the retailer's UTR, so it could never match a bank line.
No payment can be saved with it now; the old ones are flagged (scripts/
flag_request_refs.py) and fixed with the real UTR, after which they match."""

import importlib.util
from pathlib import Path

from app.database import SessionLocal
from app.models import LedgerEntry
from conftest import days_ago_iso
from helpers import add_customer
from test_reconciliation import API, _dd_mm, _pay, _upload

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "flag_request_refs.py"
spec = importlib.util.spec_from_file_location("flag_request_refs", SCRIPT)
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


def test_no_payment_is_saved_with_the_requests_own_reference(make_user, client):
    owner = make_user()
    cid = add_customer(client, owner.headers)["id"]
    for method in ("upi", "bank", "cheque", "other"):
        r = _pay(client, owner.headers, cid, 500, f"fake-{method}", method=method, ref="SCBK3ZQ9P", utr_rule="true")
        assert r.status_code == 422, (method, r.text)
        assert "payment request's own reference" in r.json()["detail"]
    assert _pay(client, owner.headers, cid, 500, "real", ref="412300001234", utr_rule="true").status_code == 200
    # A real bank reference that happens to start with SCB (Standard Chartered) is fine.
    assert _pay(client, owner.headers, cid, 500, "neft", method="bank", ref="SCBLN12345678901").status_code == 200


def test_an_old_scb_payment_is_flagged_fixed_with_the_real_utr_and_then_matches(make_user, client):
    owner = make_user()
    cid = add_customer(client, owner.headers, full_name="Gupta Stores")["id"]
    day = days_ago_iso(1)
    ok = _pay(client, owner.headers, cid, 750, "old", ref="412300009999", date=day)
    assert ok.status_code == 200, ok.text
    entry_id = ok.json()["id"]
    with SessionLocal() as db:  # what an older app's Mark received saved
        db.get(LedgerEntry, entry_id).reference_number = "SCBK3ZQ9P"
        db.commit()

    with SessionLocal() as db:
        assert script.flag(db, dry_run=True)["flagged"] >= 1
        assert script.flag(db)["businesses"][owner.business["id"]] == 1
        assert script.flag(db)["businesses"].get(owner.business["id"]) is None  # once: nothing again
    exc = client.get(f"{API}/reconciliation/exceptions", headers=owner.headers).json()
    assert [m["id"] for m in exc["missingUtr"]] == [entry_id]

    r = client.patch(f"{API}/customers/{cid}/ledger/{entry_id}/utr", headers=owner.headers, json={"utr": "512300004321"})
    assert r.status_code == 200, r.text
    assert r.json()["reference_number"] == "512300004321"
    assert client.get(f"{API}/reconciliation/exceptions", headers=owner.headers).json()["missingUtr"] == []

    rows = ["Txn Date,Narration,Ref No./Cheque No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
            f"{_dd_mm(day)},UPI/512300004321/Gupta,512300004321,{_dd_mm(day)},,750.00,1"]
    assert _upload(client, owner.headers, "\n".join(rows).encode()).status_code == 200
    [s] = client.get(f"{API}/reconciliation/suggestions", headers=owner.headers).json()
    assert (s["match"], s["collection"]["id"]) == ("utr", entry_id)  # the UTR finds it now


def test_the_fix_works_even_before_the_script_has_run(make_user, client):
    owner = make_user()
    cid = add_customer(client, owner.headers)["id"]
    entry_id = _pay(client, owner.headers, cid, 300, "old2", ref="412300007777").json()["id"]
    with SessionLocal() as db:
        db.get(LedgerEntry, entry_id).reference_number = "SCBA1B2C3"
        db.commit()
    r = client.patch(f"{API}/customers/{cid}/ledger/{entry_id}/utr", headers=owner.headers, json={"utr": "612300001111"})
    assert r.status_code == 200, r.text
    # A real UTR isn't replaced through this route.
    other = _pay(client, owner.headers, cid, 300, "real2", ref="412300008888").json()["id"]
    assert client.patch(f"{API}/customers/{cid}/ledger/{other}/utr", headers=owner.headers,
                        json={"utr": "612300002222"}).status_code == 404
