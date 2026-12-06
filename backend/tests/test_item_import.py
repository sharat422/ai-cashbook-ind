"""I1: the item master from Excel/CSV. The template, or the customer's own file
(columns guessed by name, confirmed by the owner); every bad row listed with
its reason before anything is saved; re-imports update and never duplicate;
opening stock into the godown for new items (or a reset, when asked)."""

import io
import json

from openpyxl import Workbook, load_workbook

from app.database import SessionLocal
from app.item_import import TEMPLATE_HEADERS
from app.models import StockMove
from test_stock import API, _team

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _xlsx(rows, headers=TEMPLATE_HEADERS) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(list(headers))
    for r in rows:
        ws.append(list(r))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _rows(n, price=10, opening=50, start=0):
    """Name, Code, Type, Sale price, Purchase price, Unit, HSN, GST %, Opening stock, Track stock."""
    return [[f"Item {i:04}", f"C{i:04}", "product", price + i, 8 + i, "pcs", "3401", 18, opening, "yes"]
            for i in range(start, start + n)]


def _send(client, headers, path, data, name="items.xlsx", mapping=None, reset=False):
    form = {"resetStock": "true" if reset else "false"}
    if mapping is not None:
        form["mapping"] = json.dumps(mapping)
    return client.post(f"{API}{path}", headers=headers, files={"file": (name, data, XLSX)}, data=form)


def _preview(client, headers, data, **kw):
    r = _send(client, headers, "/items/import/preview", data, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def _import(client, headers, data, **kw):
    r = _send(client, headers, "/items/import", data, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def _items(client, headers):
    return {i["name"]: i for i in client.get(f"{API}/items", headers=headers, params={"limit": 100}).json()["items"]}


def _total(client, headers):
    return client.get(f"{API}/items", headers=headers, params={"limit": 1}).json()["total"]


def _godown(client, headers, name):
    return next(i for i in client.get(f"{API}/stock", headers=headers).json()["items"] if i["name"] == name)["godown"]


def test_the_template_round_trips_and_200_rows_import_in_one_go(make_user, client):
    owner = make_user()
    r = client.get(f"{API}/items/import/template.xlsx", headers=owner.headers)
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    assert [c.value for c in wb.worksheets[0][1]] == list(TEMPLATE_HEADERS)
    ws = wb.worksheets[0]
    for row in _rows(200):
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)

    p = _preview(client, owner.headers, buf.getvalue())
    assert p["mapping"] == {"name": 0, "code": 1, "type": 2, "salePrice": 3, "purchasePrice": 4, "unit": 5,
                            "hsn": 6, "gst": 7, "opening": 8, "trackStock": 9}
    assert (p["counts"], p["issues"], p["headerRow"]) == ({"new": 200, "update": 0, "skip": 0, "failed": 0}, [], 1)
    assert p["rows"][0] == {"row": 2, "name": "Item 0000", "code": "C0000", "status": "new", "changes": [],
                            "stock": "opening", "opening": "50.000", "unit": "pcs"}
    assert _total(client, owner.headers) == 0  # the preview saved nothing

    done = _import(client, owner.headers, buf.getvalue())
    assert (done["created"], done["updated"], done["failed"]) == (200, 0, 0)
    assert _total(client, owner.headers) == 200
    item = _items(client, owner.headers)["Item 0007"]
    assert (item["code"], item["sale_price"], item["gst_rate"], item["track_stock"]) == ("C0007", 17, 18, True)
    # Opening stock: in the godown, by an opening move, and the item is on the stock list.
    assert _godown(client, owner.headers, "Item 0007") == "50.000"
    with SessionLocal() as db:
        assert db.query(StockMove).filter(StockMove.item_id == item["id"]).one().kind == "opening"


def test_five_bad_rows_are_listed_with_reasons_and_the_other_195_saved(make_user, client):
    owner = make_user()
    rows = _rows(200)
    rows[10][0] = ""            # row 12: no name
    rows[20][3] = "abc"         # row 22: price isn't a number
    rows[30][3] = None          # row 32: no price
    rows[40][7] = 12            # row 42: 12% for soap (HSN 3401) — not allowed
    rows[50][8] = -5            # row 52: negative opening stock
    data = _xlsx(rows)

    p = _preview(client, owner.headers, data)
    assert [(i["row"], i["reason"]) for i in p["issues"]] == [
        (12, "missing_name"), (22, "bad_price"), (32, "missing_price"), (42, "bad_gst"), (52, "bad_opening")]
    assert p["issues"][3] == {"row": 42, "name": "Item 0040", "reason": "bad_gst", "rate": "12"}
    assert p["counts"] == {"new": 195, "update": 0, "skip": 0, "failed": 5}
    assert _total(client, owner.headers) == 0

    done = _import(client, owner.headers, data)
    assert (done["created"], done["failed"], len(done["issues"])) == (195, 5, 5)
    assert _total(client, owner.headers) == 195


def test_reimporting_with_changed_prices_updates_and_never_duplicates(make_user, client):
    owner = make_user()
    _import(client, owner.headers, _xlsx(_rows(50)))
    dearer = _xlsx(_rows(50, price=11, opening=70))
    p = _preview(client, owner.headers, dearer)
    assert p["counts"] == {"new": 0, "update": 50, "skip": 0, "failed": 0}
    assert p["rows"][3]["changes"] == [{"field": "salePrice", "from": 13.0, "to": 14.0}]
    assert (p["rows"][3]["stock"], p["openingForExisting"]) == ("ignored", 50)  # existing items: stock as it is

    done = _import(client, owner.headers, dearer)
    assert (done["created"], done["updated"]) == (0, 50)
    assert _total(client, owner.headers) == 50
    assert _items(client, owner.headers)["Item 0003"]["sale_price"] == 14
    assert _godown(client, owner.headers, "Item 0003") == "50.000"
    assert _preview(client, owner.headers, dearer)["counts"]["skip"] == 50  # the same file again: nothing to do

    # Asked for: existing items' godown stock is set to the file's, by a stock count.
    done = _import(client, owner.headers, dearer, reset=True)
    assert done["updated"] == 50 and _godown(client, owner.headers, "Item 0003") == "70.000"
    with SessionLocal() as db:
        assert db.query(StockMove).filter(StockMove.kind == "count", StockMove.counted == 70).count() == 50

    # Renamed in the file, same code: the same item, renamed. Without a code: by name, any case.
    rows = _rows(50, price=11)
    rows[0][0] = "Item Zero"
    rows[1][1] = None
    rows[1][0] = "  ITEM 0001 "
    p = _preview(client, owner.headers, _xlsx(rows))
    assert p["counts"]["new"] == 0
    assert p["rows"][0]["changes"] == [{"field": "name", "from": "Item 0000", "to": "Item Zero"}]
    _import(client, owner.headers, _xlsx(rows))
    assert _total(client, owner.headers) == 50


def test_the_same_name_twice_in_a_file_is_flagged_before_saving(make_user, client):
    owner = make_user()
    rows = _rows(5)
    rows[3][0] = "item 0001"  # the same as row 3 (any case); its code differs
    p = _preview(client, owner.headers, _xlsx(rows))
    assert [(i["row"], i["reason"], i["rows"]) for i in p["issues"]] == [
        (3, "duplicate_in_file", "5"), (5, "duplicate_in_file", "3")]
    assert p["counts"]["new"] == 3


def test_gst_follows_the_rate_rules(make_user, client):
    owner = make_user()
    rows = [["Soap", "", "product", 10, "", "pcs", "3401", 12, "", ""],
            ["Brick", "", "product", 10, "", "pcs", "6901 00 10", 12, "", ""],
            ["Oil", "", "product", 10, "", "ltr", "1512", 0.05, "", ""],   # Excel's 5% cell
            ["Rice", "", "product", 10, "", "kg", "1006", "GST 5%", "", ""],
            ["Old", "", "product", 10, "", "pcs", "3401", 28, "", ""]]
    p = _preview(client, owner.headers, _xlsx(rows))
    assert [(i["name"], i["reason"], i["rate"]) for i in p["issues"]] == [("Soap", "bad_gst", "12"),
                                                                          ("Old", "bad_gst", "28")]
    _import(client, owner.headers, _xlsx(rows))
    got = _items(client, owner.headers)
    assert (got["Brick"]["gst_rate"], got["Oil"]["gst_rate"], got["Rice"]["gst_rate"]) == (12, 5, 5)


def test_a_customers_own_file_is_mapped_by_its_headers_and_the_owner_can_change_it(make_user, client):
    owner = make_user()
    csv = ("Stock Summary,,,,,,,\n"
           "Name of Item,Alias,Rate,MRP,GST Rate (%),Opening Qty,UOM,Stock Group\n"
           "Lux Soap 100g,LX100,32.50,38,18,120,pcs,Soaps\n"
           "Surf Excel 1kg,SE1K,\"1,150.00\",1250,18,24,pcs,Detergents\n").encode()
    p = _preview(client, owner.headers, csv, name="tally.csv")
    assert p["headerRow"] == 2
    assert p["mapping"] == {"name": 0, "code": 1, "type": None, "salePrice": 2, "purchasePrice": None,
                            "unit": 6, "hsn": None, "gst": 4, "opening": 5, "trackStock": None}
    assert p["sample"][:3] == ["Lux Soap 100g", "LX100", "32.50"]
    # The owner picks MRP as the sale price instead.
    p = _preview(client, owner.headers, csv, name="tally.csv", mapping={**p["mapping"], "salePrice": 3})
    assert p["counts"]["new"] == 2
    _import(client, owner.headers, csv, name="tally.csv", mapping={**p["mapping"], "salePrice": 3})
    got = _items(client, owner.headers)["Surf Excel 1kg"]
    assert (got["sale_price"], got["code"], got["track_stock"]) == (1250, "SE1K", True)
    assert _godown(client, owner.headers, "Surf Excel 1kg") == "24.000"


def test_a_thousand_rows_complete_and_more_are_refused(make_user, client):
    owner = make_user()
    done = _import(client, owner.headers, _xlsx(_rows(1000)))
    assert (done["created"], done["failed"]) == (1000, 0)
    assert _total(client, owner.headers) == 1000
    r = _send(client, owner.headers, "/items/import/preview", _xlsx(_rows(1001)))
    assert r.status_code == 422 and "up to 1,000" in r.json()["detail"]


def test_only_the_owner_imports(make_user, client):
    owner, [(_, staff), (_, accountant)] = _team(make_user, client, "staff", "accountant")
    for who in (staff, accountant):
        assert _send(client, who, "/items/import/preview", _xlsx(_rows(2))).status_code == 403
        assert _send(client, who, "/items/import", _xlsx(_rows(2))).status_code == 403
        assert client.get(f"{API}/items/import/template.xlsx", headers=who).status_code == 403


def test_an_item_code_belongs_to_one_item(make_user, client):
    owner = make_user()
    body = {"name": "Soap", "code": "A1", "sale_price": 10}
    soap = client.post(f"{API}/items", headers=owner.headers, json=body).json()
    r = client.post(f"{API}/items", headers=owner.headers, json={**body, "name": "Oil", "code": "a1"})
    assert (r.status_code, r.json()["code"]) == (409, "item_code_taken")
    # An older app's edit (no code sent) keeps the code; search finds it.
    r = client.patch(f"{API}/items/{soap['id']}", headers=owner.headers, json={"name": "Soap", "sale_price": 12})
    assert r.json()["code"] == "A1"
    found = client.get(f"{API}/items", headers=owner.headers, params={"q": "a1"}).json()["items"]
    assert [i["name"] for i in found] == ["Soap"]
