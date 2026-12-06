"""I2: a printed price list (photos or a PDF) read into ONE draft of item rows,
with a confidence per row. All pages go in one call, so the headings are read
once; a heading row read again, or a row on two overlapping photos, is dropped.
No key on the server: the setup message, never a guessed draft."""

import io
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from PIL import Image

from app.config import settings
from test_stock import API, _team


def _photo() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, format="JPEG")
    return buf.getvalue()


def _reader(rows):
    client = MagicMock()
    client.messages.create.return_value = SimpleNamespace(
        content=[SimpleNamespace(type="tool_use", input={"rows": rows})])
    return client


def _scan(client, headers, files):
    return client.post(f"{API}/items/price-list/scan", headers=headers,
                       files=[("pages", f) for f in files])


def _row(name, mrp, rate, confidence=0.95, unsure=(), **extra):
    return {"name": name, "code": None, "mrp": mrp, "sale_price": rate, "purchase_price": None, "unit": "pcs",
            "hsn": "3401", "gst": 18, "confidence": confidence, "unsure": list(unsure), **extra}


def test_two_photos_make_one_draft_with_the_heading_read_once(make_user, client, monkeypatch):
    monkeypatch.setattr(settings, "anthropic_api_key", "test-key")
    owner = make_user(ai_consent=True)
    reader = _reader([
        _row("Lux Soap 100g", 38, 32.5),
        _row("Surf Excel 1kg", 1250, "1150", unsure=["sale_price", "colour"]),  # 'colour' isn't a field
        {"name": "Item Name", "mrp": None, "sale_price": None, "confidence": 0.9, "unsure": []},  # page 2's heading
        _row("Surf Excel 1kg", 1250, 1150),  # the same row on both photos
        _row("Vim Bar 200g", 25, 21, confidence=0.4, unsure=["mrp"]),  # blurred
    ])
    with patch("anthropic.Anthropic", return_value=reader):
        r = _scan(client, owner.headers, [("p1.jpg", _photo(), "image/jpeg"), ("p2.jpg", _photo(), "image/jpeg")])
    assert r.status_code == 200, r.text
    assert [(x["name"], x["sale_price"], x["confidence"], x["unsure"]) for x in r.json()["rows"]] == [
        ("Lux Soap 100g", 32.5, 0.95, []), ("Surf Excel 1kg", 1150.0, 0.95, ["sale_price"]),
        ("Vim Bar 200g", 21.0, 0.4, ["mrp"])]
    # One call, both pages in it, then the instruction.
    request = reader.messages.create.call_args.kwargs
    content = request["messages"][0]["content"]
    assert [c["type"] for c in content] == ["image", "image", "text"]
    assert "2 page(s) are ONE printed price list" in content[2]["text"]
    assert request["tools"][0]["name"] == "report_price_list"


def test_a_pdf_goes_as_a_document(make_user, client, monkeypatch):
    monkeypatch.setattr(settings, "anthropic_api_key", "test-key")
    owner = make_user(ai_consent=True)
    reader = _reader([_row("Lux Soap 100g", 38, 32.5)])
    with patch("anthropic.Anthropic", return_value=reader):
        r = _scan(client, owner.headers, [("rates.pdf", b"%PDF-1.4 fake", "application/pdf")])
    assert r.status_code == 200, r.text
    block = reader.messages.create.call_args.kwargs["messages"][0]["content"][0]
    assert (block["type"], block["source"]["media_type"]) == ("document", "application/pdf")


def test_no_key_on_the_server_gives_the_setup_message(make_user, client, monkeypatch):
    monkeypatch.setattr(settings, "anthropic_api_key", "")
    owner = make_user(ai_consent=True)
    r = _scan(client, owner.headers, [("p1.jpg", _photo(), "image/jpeg")])
    assert (r.status_code, r.json()["code"]) == (503, "price_list_ai_setup")
    assert "isn't set up" in r.json()["detail"]


def test_owner_only_with_ai_consent_and_a_page_limit(make_user, client, monkeypatch):
    monkeypatch.setattr(settings, "anthropic_api_key", "test-key")
    owner, [(_, staff)] = _team(make_user, client, "staff")
    page = ("p1.jpg", _photo(), "image/jpeg")
    assert _scan(client, staff, [page]).status_code == 403
    no_ai = make_user(ai_consent=False)
    assert _scan(client, no_ai.headers, [page]).status_code == 403
    me = make_user(ai_consent=True)
    r = _scan(client, me.headers, [page] * 11)
    assert (r.status_code, r.json()["code"]) == (422, "price_list_pages")
