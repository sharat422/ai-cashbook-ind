from conftest import today_iso
from helpers import add_customer
from test_batches import _expired_purchase
from test_beats import _beat, _team
from test_daily_close_lock import _close
from test_orders import _book
from test_reconciliation import _pay, _upload, _dd_mm
from test_stock import _item, _transfer

API = "/api/v1"
HOME = API + "/dashboard/attention"


def test_owner_only_unique_orders_and_open_beats(make_user, client):
    owner, [(uid, rep), (_, accountant)] = _team(make_user, client, "staff", "accountant")
    h = owner.headers
    empty = {"upi": 0, "shortOrders": 0, "openBeats": []}
    assert client.get(HOME, headers=h).json() == empty
    for headers in (rep, accountant):
        assert client.get(HOME, headers=headers).status_code == 403
    shop = add_customer(client, h)["id"]
    beat = _beat(client, owner, "North", user_id=uid, customers=[shop])["id"]
    a, b = _item(client, h, "A"), _item(client, h, "B")
    assert _book(client, h, shop, [(a, 2), (b, 3)], beat=beat, key="two").status_code == 200
    assert client.get(HOME, headers=h).json() == dict(empty, shortOrders=1, openBeats=[beat])
    assert _close(client, h, beat, "0").status_code == 200
    assert client.get(HOME, headers=h).json()["openBeats"] == []
    assert client.get(HOME, headers=make_user().headers).json() == empty


def test_upi_suggestion_leaves_attention_only_when_confirmed(user, client):
    h = user.headers
    shop = add_customer(client, h)["id"]
    assert _pay(client, h, shop, 125, "upi", ref="512345678901").status_code == 200
    assert _pay(client, h, shop, 25, "cash", method="cash").status_code == 200
    date = _dd_mm(today_iso())
    csv = f"Txn Date,Narration,Ref No./Cheque No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n{date},UPI/512345678901,512345678901,{date},,125,125"
    assert _upload(client, h, csv.encode()).status_code == 200
    assert client.get(HOME, headers=h).json()["upi"] == 1
    [suggestion] = client.get(API + "/reconciliation/suggestions", headers=h).json()
    result = client.post(API + "/reconciliation/confirm", headers=h, json={
        "bankLineId": suggestion["bankLine"]["id"], "entryId": suggestion["collection"]["id"]})
    assert result.status_code == 200
    assert client.get(HOME, headers=h).json()["upi"] == 0


def test_order_and_bill_availability_excludes_expired_without_hiding_physical(make_user, client):
    owner, [(uid, rep)] = _team(make_user, client, "staff")
    h = owner.headers
    product = _item(client, h, "Milk", opening=10)
    _expired_purchase(client, h, product)
    assert _transfer(client, h, product, 3, uid).status_code == 200
    [row] = client.get(API + "/stock", headers=h).json()["items"]
    assert (row["godown"], row["saleableGodown"]) == ("11.000", "7.000")
    assert row["saleableVans"] == {uid: "3.000"}
    [van] = client.get(API + "/stock/van", headers=rep).json()
    assert van["quantity"] == van["saleable"] == "3.000"
    [order] = client.get(API + "/order-items", headers=rep).json()["items"]
    assert order["stock_qty"] == 14 and float(order["saleable_qty"]) == 10
    assert order["purchase_price"] == 0 and "vans" not in order
