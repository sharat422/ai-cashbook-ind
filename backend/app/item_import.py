"""I1: the item master from Excel/CSV — our template, a company's rate list, or
an export from Tally / Marg / Busy / Vyapar.

The same file reader as the khata and bank imports (bank_statement._rows) and
the same steps: columns are guessed from their names and the owner confirms
them on one screen; `plan()` is the dry run and writes nothing; `run()` plans
again and writes everything in one commit.

A row is the same item as one in the catalogue by its code when the file has
one, else by name (trimmed, any case): importing a file again updates those
items and never adds them twice. A blank cell leaves an item's value as it is.
Opening stock goes into the godown through stock.opening (the item form's
path), for new items only — or, when the owner asks, existing items' godown
stock is set to it by a stock count (stock.count). Row problems are reason
codes, shown by the app in the owner's language.
"""
from __future__ import annotations

import io
import re
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import gst, stock
from .bank_statement import StatementError, parse_amount
from .bank_statement import _rows as read_rows
from .calc import today_iso
from .errors import AppError
from .ledger_import import _NO, _YES, ImportFileError, _cell_text, _key
from .models import Business, GstRateChangeLog, Item, User

FIELDS = ("name", "code", "type", "salePrice", "purchasePrice", "unit", "hsn", "gst", "opening", "trackStock")
REQUIRED = ("name", "salePrice")
MAX_ITEMS = 1000
MAX_PRICE = Decimal("10000000")  # a bill's rate can't be more (billing._rate)
TEMPLATE_HEADERS = ("Name", "Code", "Type", "Sale price", "Purchase price", "Unit", "HSN", "GST %",
                    "Opening stock", "Track stock")
ATTR = {"name": "name", "code": "code", "type": "type", "salePrice": "sale_price",
        "purchasePrice": "purchase_price", "unit": "unit", "hsn": "hsn_sac", "gst": "gst_rate",
        "trackStock": "track_stock"}
FIELD_OF = {a: f for f, a in ATTR.items()}

# Common header names, best first (the template's own, then rate lists and
# Tally / Marg / Busy / Vyapar exports). Exact match first, then "starts with"
# for the longer names ("Sale Price (Rs)").
_HEADERS = {
    "name": ("name", "itemname", "item", "productname", "product", "nameofitem", "stockitem", "stockitemname",
             "particulars", "description", "itemdescription", "material", "materialname", "brand",
             "పేరు", "వస్తువు", "సరుకు", "नाम", "सामान", "वस्तु"),
    "code": ("code", "itemcode", "productcode", "sku", "skucode", "partno", "partnumber", "alias", "itemalias",
             "barcode", "itemno", "articleno", "materialcode"),
    "type": ("type", "itemtype", "goodsorservice", "goodsservice", "producttype"),
    "salePrice": ("saleprice", "sellingprice", "salesprice", "salerate", "sellingrate", "salesrate", "rate",
                  "price", "unitprice", "dealerprice", "retailprice", "listprice", "mrp", "ధర", "दाम", "रेट"),
    "purchasePrice": ("purchaseprice", "purchaserate", "costprice", "cost", "costrate", "buyingprice",
                      "landingcost", "landedcost", "purchase"),
    "unit": ("unit", "units", "uom", "unitofmeasure", "unitofmeasurement", "baseunit", "baseunits", "measure"),
    "hsn": ("hsn", "hsncode", "hsnsac", "hsnsaccode", "hsnno", "sac", "saccode"),
    "gst": ("gst", "gstrate", "gstpercent", "gstpct", "gstper", "rateofgst", "taxrate", "tax", "taxpercent",
            "igst", "igstrate", "gstrateinpercent"),
    "opening": ("openingstock", "opening", "openingqty", "openingquantity", "openingbalance", "stock",
                "stockqty", "qty", "quantity", "closingstock", "currentstock", "balanceqty", "instock"),
    "trackStock": ("trackstock", "stocktracking", "maintainstock", "trackinventory"),
}
_HEADERS = {f: tuple(_key(n) for n in names) for f, names in _HEADERS.items()}

_PRODUCT = {_key(w) for w in ("product", "products", "goods", "good", "item", "p", "g", "सामान", "వస్తువు")}
_SERVICE = {_key(w) for w in ("service", "services", "s", "सेवा", "సేవ")}
_ON = _YES | {"on", "track"}
_OFF = (_NO - {""}) | {"off"}
_GST_TEXT = re.compile(r"^(?:i?gst)?@?(\d+(?:\.\d+)?)%?$", re.IGNORECASE)


class _Bad(Exception):
    def __init__(self, reason: str, **params):
        super().__init__(reason)
        self.issue = {"reason": reason, **params}


@dataclass
class ItemRow:
    row: int  # 1-based, as the owner sees it in the file
    name: str
    code: str | None
    values: dict  # Item columns this row gives (a blank cell gives nothing)
    gst: list[Decimal] | None  # what the GST cell could mean (checked once the HSN is known)
    opening: Decimal | None


@dataclass
class Plan:
    file_name: str
    headers: list[str]
    header_row: int
    mapping: dict[str, int | None]
    missing: list[str]
    sample: list[str]
    row_count: int = 0
    rows: list[dict] = field(default_factory=list)  # each good row: new / update / skip
    issues: list[dict] = field(default_factory=list)  # each bad row, with its reason
    new: list[ItemRow] = field(default_factory=list)
    updates: list[tuple[ItemRow, Item, dict]] = field(default_factory=list)
    resets: list[tuple[Item, Decimal]] = field(default_factory=list)
    opening_for_existing: int = 0

    def count(self, status: str) -> int:
        return sum(r["status"] == status for r in self.rows)


# ------------------------------------------------------------------ columns

def guess_mapping(headers: list) -> dict[str, int | None]:
    keys = [_key(h) for h in headers]
    out: dict[str, int | None] = dict.fromkeys(FIELDS)
    used: set[int] = set()
    for exact in (True, False):
        for f in FIELDS:
            if out[f] is not None:
                continue
            for name in _HEADERS[f]:
                if not exact and len(name) < 6:  # "stock" would take "Stock Group"
                    continue
                i = next((i for i, k in enumerate(keys) if i not in used
                          and (k == name if exact else k.startswith(name))), None)
                if i is not None:
                    out[f] = i
                    used.add(i)
                    break
    return out


def _header_row(rows: list[list]) -> int:
    for i, row in enumerate(rows[:20]):
        if sum(v is not None for v in guess_mapping(row).values()) >= 2:
            return i
    for i, row in enumerate(rows[:20]):
        if any(_cell_text(c) for c in row):
            return i
    raise ImportFileError("The file has no rows.")


def _clean_mapping(raw: dict | None, guessed: dict, width: int) -> dict[str, int | None]:
    if raw is None:
        return guessed
    out = {}
    for f in FIELDS:
        v = raw.get(f)
        if v is None or v == "":
            out[f] = None
        elif isinstance(v, int) and not isinstance(v, bool) and 0 <= v < width:
            out[f] = v
        else:
            raise ImportFileError(f"Column for '{f}' is not in the file.")
    picked = [v for v in out.values() if v is not None]
    if len(picked) != len(set(picked)):
        raise ImportFileError("Each column can be used for one thing only.")
    return out


# --------------------------------------------------------------------- rows

def _text(cell, f: str, limit: int) -> str | None:
    t = _cell_text(cell)
    if len(t) > limit:
        raise _Bad("too_long", field=f)
    return t or None


def _price(cell, reason: str) -> Decimal | None:
    if isinstance(cell, float):
        cell = round(cell, 2)  # Excel float noise
    try:
        v = parse_amount(cell)
    except ValueError:
        raise _Bad(reason) from None
    if v is None:
        return None
    if v < 0 or v > MAX_PRICE:
        raise _Bad(reason)
    return v.quantize(Decimal("0.01"), ROUND_HALF_UP)


def _gst_options(cell) -> list[Decimal] | None:
    """18, "18%", "GST 18%", or Excel's 0.18 from a cell formatted as a percentage."""
    if _cell_text(cell) == "":
        return None
    if isinstance(cell, (int, float)) and not isinstance(cell, bool):
        v = Decimal(str(round(cell, 4)))
        return [v, v * 100] if 0 < v < 1 else [v]
    m = _GST_TEXT.match(re.sub(r"\s+", "", _cell_text(cell)))
    if not m:
        raise _Bad("bad_gst", rate=_cell_text(cell)[:20])
    return [Decimal(m.group(1))]


def _opening(cell) -> Decimal | None:
    if _cell_text(cell) == "":
        return None
    if isinstance(cell, float):
        cell = round(cell, 3)
    try:
        q = stock.quantity(str(cell).replace(",", "").strip(), allow_zero=True)
    except HTTPException:
        raise _Bad("bad_opening") from None
    return q or None


def _parse_row(n: int, cells: list, m: dict) -> ItemRow:
    def cell(f):
        i = m.get(f)
        return cells[i] if i is not None and i < len(cells) else None

    name = _text(cell("name"), "name", 200)
    if not name:
        raise _Bad("missing_name")
    price = _price(cell("salePrice"), "bad_price")
    if price is None:
        raise _Bad("missing_price")
    values: dict = {"name": name, "sale_price": float(price)}
    code = _text(cell("code"), "code", 40)
    if code:
        values["code"] = code
    kind = _key(_cell_text(cell("type")))
    if kind in _PRODUCT:
        values["type"] = "product"
    elif kind in _SERVICE:
        values["type"] = "service"
    elif kind:
        raise _Bad("bad_type", value=_cell_text(cell("type"))[:20])
    cost = _price(cell("purchasePrice"), "bad_purchase_price")
    if cost is not None:
        values["purchase_price"] = float(cost)
    for f, attr, limit in (("unit", "unit", 20), ("hsn", "hsn_sac", 20)):
        if (t := _text(cell(f), f, limit)) is not None:
            values[attr] = t
    track = _key(_cell_text(cell("trackStock")))
    if track in _ON or _cell_text(cell("trackStock")) in ("✓", "✔"):
        values["track_stock"] = True
    elif track in _OFF:
        values["track_stock"] = False
    elif track:
        raise _Bad("bad_track")
    return ItemRow(row=n, name=name, code=code, values=values, gst=_gst_options(cell("gst")),
                   opening=_opening(cell("opening")))


def _rate(options: list[Decimal], hsn: str) -> float:
    for v in options:
        try:
            return float(gst.clean_rate(v, hsn=hsn))  # the item form's rules (12%: bricks and tiles)
        except HTTPException:
            continue
    raise _Bad("bad_gst", rate=f"{options[0].normalize():f}")


def _issue(n: int, name: str | None, bad: _Bad) -> dict:
    return {"row": n, "name": name or "", **bad.issue}


# --------------------------------------------------------------------- plan

def plan(db: Session, business: Business, data: bytes, file_name: str, mapping: dict | None = None,
         reset_stock: bool = False) -> Plan:
    try:
        rows = read_rows(data, file_name)
    except StatementError as err:
        raise ImportFileError(str(err)) from err
    h = _header_row(rows)
    headers = [_cell_text(c) for c in rows[h]]
    m = _clean_mapping(mapping, guess_mapping(rows[h]), len(headers))
    body = [(h + 2 + i, r) for i, r in enumerate(rows[h + 1:]) if any(_cell_text(c) for c in r)]
    if len(body) > MAX_ITEMS:
        raise ImportFileError(f"The file has {len(body):,} items; up to {MAX_ITEMS:,} can be imported at once. "
                              "Split it and import each part.")
    first = body[0][1] if body else []
    p = Plan(file_name=file_name, headers=headers, header_row=h + 1, mapping=m,
             missing=[f for f in REQUIRED if m[f] is None],
             sample=[_cell_text(first[i]) if i < len(first) else "" for i in range(len(headers))],
             row_count=len(body))
    if p.missing:
        return p

    parsed: list[ItemRow] = []
    for n, cells in body:
        try:
            parsed.append(_parse_row(n, cells, m))
        except _Bad as bad:
            p.issues.append(_issue(n, _cell_text(cells[m["name"]]) if m["name"] < len(cells) else "", bad))

    # The same item twice in the file (by name, or by code): neither row is guessed at.
    twice: dict[int, set[int]] = defaultdict(set)
    for key in (lambda r: _key(r.name), lambda r: (r.code or "").casefold()):
        groups: dict[str, list[int]] = defaultdict(list)
        for r in parsed:
            if key(r):
                groups[key(r)].append(r.row)
        for ns in groups.values():
            for n in ns if len(ns) > 1 else ():
                twice[n].update(x for x in ns if x != n)

    items = db.scalars(select(Item).where(Item.business_id == business.id)).all()
    by_code = {i.code.casefold(): i for i in items if i.code}
    by_name: dict[str, list[Item]] = defaultdict(list)
    for i in items:
        by_name[_key(i.name)].append(i)
    claimed: dict[str, int] = {}
    for r in parsed:
        try:
            if r.row in twice:
                raise _Bad("duplicate_in_file", rows=", ".join(map(str, sorted(twice[r.row]))))
            item = by_code.get(r.code.casefold()) if r.code else None
            if item is None:
                same = by_name.get(_key(r.name), [])
                if len(same) > 1:
                    raise _Bad("ambiguous_name")
                item = same[0] if same else None
                if item is not None and r.code and item.code and item.code.casefold() != r.code.casefold():
                    raise _Bad("code_conflict", code=item.code)
            elif any(i.id != item.id for i in by_name.get(_key(r.name), [])):
                raise _Bad("name_taken")  # renamed by code to another item's name
            if item is not None and item.id in claimed:
                raise _Bad("duplicate_in_file", rows=str(claimed[item.id]))
            if r.gst is not None:
                r.values["gst_rate"] = _rate(r.gst, r.values.get("hsn_sac") or (item.hsn_sac if item else "") or "")
            product = r.values.get("type", item.type if item else "product") == "product"
            if item is None:
                r.values.setdefault("track_stock", product)  # imported products are stocked
                if not product:
                    r.values["track_stock"] = False
                if product and r.opening and not r.values["track_stock"]:
                    raise _Bad("opening_untracked")
                p.new.append(r)
                p.rows.append(_row_dto(r, "new", {}, "opening" if product and r.opening else None))
                continue
            claimed[item.id] = r.row
            if item.stock_qty and "track_stock" in r.values:
                r.values["track_stock"] = True  # it has stock: it stays tracked (as on the item form)
            reset = reset_stock and product and r.opening is not None
            if reset:
                if r.values.get("track_stock") is False:
                    raise _Bad("opening_untracked")
                r.values["track_stock"] = True
            if r.opening is not None and product:
                p.opening_for_existing += 1
            changes = {k: v for k, v in r.values.items() if getattr(item, k) != v}
            stock_note = "reset" if reset else ("ignored" if r.opening is not None and product else None)
            if changes or reset:
                p.updates.append((r, item, changes))
                if reset:
                    p.resets.append((item, r.opening))
                p.rows.append(_row_dto(r, "update", {k: (getattr(item, k), v) for k, v in changes.items()}, stock_note))
            else:
                p.rows.append(_row_dto(r, "skip", {}, stock_note))
        except _Bad as bad:
            p.issues.append(_issue(r.row, r.name, bad))
    p.issues.sort(key=lambda i: i["row"])
    return p


def _row_dto(r: ItemRow, status: str, changes: dict, stock_note: str | None) -> dict:
    return {"row": r.row, "name": r.name, "code": r.code, "status": status,
            "changes": [{"field": FIELD_OF[k], "from": a, "to": b} for k, (a, b) in changes.items()],
            "stock": stock_note, "opening": None if r.opening is None else f"{r.opening:f}",
            "unit": r.values.get("unit")}


def preview_dto(p: Plan) -> dict:
    return {"fileName": p.file_name, "headers": p.headers, "headerRow": p.header_row, "mapping": p.mapping,
            "missing": p.missing, "sample": p.sample, "rowCount": p.row_count,
            "counts": {"new": p.count("new"), "update": p.count("update"), "skip": p.count("skip"),
                       "failed": len(p.issues)},
            "openingForExisting": p.opening_for_existing, "rows": p.rows, "issues": p.issues}


# ---------------------------------------------------------------------- run

def record_rate_change(db: Session, business: Business, user: User, item: Item, new_rate) -> None:
    """Logged, never applied backwards: saved invoices keep their own rate and tax."""
    old, new = Decimal(str(item.gst_rate)), Decimal(str(new_rate))
    if old != new:
        db.add(GstRateChangeLog(business_id=business.id, item_id=item.id, item_name=item.name,
                                old_rate=old, new_rate=new, changed_by=user.id))


def run(db: Session, business: Business, user: User, role: str, data: bytes, file_name: str,
        mapping: dict | None, reset_stock: bool = False) -> dict:
    # One import at a time per business: a double tap plans against the first one's items.
    db.execute(select(Business).where(Business.id == business.id).with_for_update())
    p = plan(db, business, data, file_name, mapping, reset_stock)
    if p.missing:
        raise ImportFileError("Choose the name and sale price columns first.")
    for r in p.new:
        item = Item(business_id=business.id, stock_qty=0.0, **r.values)
        db.add(item)
        db.flush()
        if item.type == "product" and r.opening:
            stock.opening(db, business, user, item, float(r.opening))  # the item form's opening stock
    for r, item, changes in p.updates:
        if "gst_rate" in changes:
            record_rate_change(db, business, user, item, changes["gst_rate"])
        for k, v in changes.items():
            setattr(item, k, v)
    if p.resets:  # the owner chose to set existing items' godown stock: a stock count (it commits)
        stock.count(db, business, user, role, location="godown", van_user_id=None, day=today_iso(),
                    lines=[(item.id, q) for item, q in p.resets], client_id=None)
    else:
        db.commit()
    return {"created": p.count("new"), "updated": p.count("update"), "skipped": p.count("skip"),
            "failed": len(p.issues), "issues": p.issues}


def code_taken(db: Session, business: Business, code: str, except_id: str | None = None) -> None:
    """One code per item (any case), for the item form."""
    q = select(Item).where(Item.business_id == business.id, func.lower(Item.code) == code.lower())
    if except_id:
        q = q.where(Item.id != except_id)
    other = db.scalars(q).first()
    if other is not None:
        raise AppError(409, "item_code_taken", f"{other.name} already has code {code}.", name=other.name, value=code)


# ----------------------------------------------------------------- template

HELP = (
    "One item per row. Name and Sale price are needed; the rest can be left blank.",
    "Code: your own item code (optional). With a code, importing the file again updates that item even "
    "after it was renamed.",
    "Type: product or service (blank = product).",
    "Sale price, Purchase price: in rupees, e.g. 28.50.",
    "Unit: pcs, kg, ltr, box…",
    "HSN: the item's HSN code.",
    "GST %: 0, 5, 18 or 40 (12 only for bricks and tiles; 3 gold and silver; 0.25 rough diamonds).",
    "Opening stock: how many are in the godown now. Used for new items only.",
    "Track stock: yes or no (blank = yes for products).",
    "Up to 1,000 items per file. Importing the same file again updates the items: it never adds one twice.",
)


def template() -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Items"
    ws.append(TEMPLATE_HEADERS)
    for c in ws[1]:
        c.font = Font(bold=True)
        ws.column_dimensions[c.column_letter].width = max(12, len(str(c.value)) + 4)
    ws.column_dimensions["A"].width = 32
    ws.freeze_panes = "A2"
    how = wb.create_sheet("How to fill")
    for line in HELP:
        how.append([line])
    how.column_dimensions["A"].width = 110
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
