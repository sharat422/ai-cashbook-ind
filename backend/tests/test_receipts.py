import jwt
import pytest

from app import storage
from app.config import settings
from app.database import SessionLocal
from app.models import Expense, Income, LedgerEntry
from conftest import today_iso
from helpers import add_customer
from scripts.receipt_inventory import inspect, run
from test_beats import _beat, _team

DATA = b"\xff\xd8\xffsynthetic"


@pytest.fixture(autouse=True)
def roots(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "PRIVATE", tmp_path / "private")
    monkeypatch.setattr(storage, "LEGACY", tmp_path / "old")


@pytest.mark.parametrize("model", [Income, Expense, LedgerEntry])
def test_receipt_access(client, make_user, model):
    owner, [(uid, staff), (_, other), (_, accountant)] = _team(
        make_user, client, "staff", "staff", "accountant")
    form = {"amount": "90", "date": today_iso(), "client_id": "sample"}
    if model is LedgerEntry:
        shop = add_customer(client, owner.headers)["id"]
        beat = _beat(client, owner, "North", user_id=uid, customers=[shop])
        form.update(type="credit", beat_id=beat["id"])
        path = f"/api/v1/customers/{shop}/ledger"
    else:
        path = "/api/v1/" + model.__tablename__
        form.update(category="Sales" if model is Income else "Fuel")
    response = client.post(path, headers=owner.headers, data=form,
                           files={"attachment": ("bill.jpg", DATA, "image/jpeg")})
    assert response.status_code == 200, response.text
    entry = response.json()
    name = entry["attachment_url"].split("/")[-1]
    url = "/uploads/" + name
    old, private = storage.paths(name)
    assert private.read_bytes() == DATA and not old.exists()
    for headers in (owner.headers, accountant):
        ok = client.get(url, headers=headers)
        assert ok.status_code == 200 and ok.content == DATA
        assert ok.headers["cache-control"] == "private, no-store"
    foreign = make_user()
    expired = jwt.encode({"sub": uid, "exp": 1}, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    for headers in ({}, foreign.headers, other, {"Authorization": "Bearer " + expired},
                    dict(owner.headers, **{"X-Business-Id": foreign.business["id"]})):
        assert client.get(url, headers=headers).status_code in (401, 403, 404)
    if model is LedgerEntry:
        assert client.get(url, headers=staff).content == DATA
    else:
        assert client.get(url, headers=staff).status_code == 404
    assert client.delete(f"/api/v1/team/{uid}", headers=owner.headers).status_code == 204
    assert client.get(url, headers=staff).status_code in (403, 404)

    with SessionLocal() as db:
        parent = db.get(model, entry["id"])
        parent.attachment_url = "https://old.invalid" + url
        db.commit()
        private.unlink()
        assert client.get(url, headers=owner.headers).status_code == 404
        assert any(r.get("status") == "missing" for r in run(db, "inventory"))
        storage.write_object(old, DATA)
        assert inspect(name)["status"] == "legacy_only" and not private.exists()
        for mode in ("migrate", "rollback"):
            assert inspect(name, mode)["status"] == "verified"
            assert private.exists() == (mode == "migrate")
            assert client.get(url, headers=owner.headers).content == DATA
            assert client.get(url).status_code == 403
        db.delete(parent)
        db.commit()
        assert client.get(url, headers=owner.headers).status_code == 404


def test_invalid_objects(client, user):
    for name in ("secret.pdf", "a"*32 + ".exe", "a"*32 + ".jpg.bak"):
        assert client.get("/uploads/" + name, headers=user.headers).status_code == 404
    name = "a"*32 + ".jpg"
    old, private = storage.paths(name)
    storage.write_object(old, DATA)
    storage.write_object(private, DATA + b"x")
    assert inspect(name, "migrate")["status"] == "conflict"
    assert old.exists() and private.exists()
    assert client.get("/uploads/" + name, headers=user.headers).status_code == 404
    assert not storage.verified(name, b"%PDF-fake")
    assert not storage.verified(name, DATA + bytes(storage.LIMIT))
