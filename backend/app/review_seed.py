"""Fictional sample data for the store-review number (REVIEW_LOGIN_PHONE / REVIEW_LOGIN_CODE).

Run it once against the production server, from a shell where REVIEW_LOGIN_PHONE and
REVIEW_LOGIN_CODE are set in the environment (never in code, a file in git, or chat):

    python -m app.review_seed https://<server>

It logs in as the review number (no SMS) and, if that number has no business yet,
makes "Sample Traders (demo)" through the public API, like the app would: one beat
with 5 made-up shops (no phone numbers, so nobody real is messaged), items in the
godown and on the owner's own van, open bills (one paid in part, cash + UPI, with a
promise to pay the rest), an income and an expense. Run again, it changes nothing.
"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from typing import Callable

import httpx

IST = timezone(timedelta(hours=5, minutes=30))
API = "/api/v1"
SHOPS = ("Demo Kirana Store", "Sample General Stores", "Test Mart", "Example Traders", "Mock Provision Store")

Call = Callable[..., httpx.Response]


def _ok(r: httpx.Response) -> dict:
    if r.status_code >= 400:
        raise SystemExit(f"{r.request.method} {r.request.url.path}: HTTP {r.status_code} {r.text[:300]}")
    return r.json()


def seed(call: Call, mobile: str, code: str) -> bool:
    """`call(method, path, **kwargs)` sends one request. True if it made the sample business."""
    vid = _ok(call("POST", f"{API}/auth/otp/request", json={"mobile": mobile}))["verificationId"]
    login = _ok(call("POST", f"{API}/auth/otp/verify",
                     json={"verificationId": vid, "mobile": mobile, "otp": code}))
    h = {"Authorization": f"Bearer {login['token']}"}
    if _ok(call("GET", f"{API}/me/businesses", headers=h)):
        return False  # already seeded (or the owner set it up): leave it alone

    def post(path: str, **kw) -> dict:
        return _ok(call("POST", f"{API}{path}", headers=h, **kw))

    owner = login["user"]["id"]
    now = datetime.now(IST)
    today, tomorrow = now.date().isoformat(), (now + timedelta(days=1)).date().isoformat()
    post("/businesses", json={"businessName": "Sample Traders (demo)", "ownerName": "Demo Owner",
                              "businessType": "Distributor", "state": "Karnataka", "gstRegistered": False})
    soap, biscuits, tea = (post("/items", json={"name": name, "unit": "pcs", "sale_price": price,
                                                "track_stock": True, "stock_qty": 200})["id"]
                           for name, price in (("Sample Soap 100g", 40), ("Sample Biscuits", 25), ("Sample Tea 250g", 120)))
    for item, qty in ((soap, 40), (biscuits, 60)):  # load the owner's own van from the godown
        post("/stock/transfers", json={"itemId": item, "quantity": qty, "vanUserId": owner, "date": today,
                                       "clientId": f"review-seed-load-{item}"})
    shops = [post("/customers", json={"full_name": name})["id"] for name in SHOPS]
    beat = post("/beats", json={"name": "Sample Market Road", "weekdays": list(range(7)),
                                "assignedUserId": owner, "customerIds": shops})["id"]

    def bill(shop: str, location: str, lines: list[tuple[str, int]]) -> None:
        post("/bills", json={"customerId": shop, "date": today, "location": location, "beatId": beat,
                             "lines": [{"itemId": i, "quantity": q} for i, q in lines]})

    def paid(shop: str, amount: int, method: str, n: int, **extra) -> None:
        post(f"/customers/{shop}/ledger", data={"type": "payment", "amount": str(amount), "date": today,
                                               "client_id": f"review-seed-pay-{n}", "payment_method": method,
                                               "beat_id": beat, **extra})

    bill(shops[0], "van", [(soap, 10), (biscuits, 20)])   # ₹900
    bill(shops[1], "godown", [(tea, 5)])                    # ₹600, open
    bill(shops[2], "van", [(biscuits, 12)])                 # ₹300
    paid(shops[0], 300, "cash", 1)
    paid(shops[0], 200, "upi", 2, reference_number="000000000001")
    paid(shops[2], 100, "cash", 3)
    post("/visits", json={"clientId": "review-seed-visit", "beatId": beat, "customerId": shops[0],
                          "outcome": "visited_no_order", "promiseDate": tomorrow, "promiseAmount": 400})
    post("/incomes", data={"amount": "1500", "category": "Sales", "date": today, "client_id": "review-seed-in"})
    post("/expenses", data={"amount": "250", "category": "Fuel", "vendor": "Sample Petrol Pump", "date": today,
                            "client_id": "review-seed-out"})
    return True


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python -m app.review_seed https://<server>")
    mobile, code = os.environ.get("REVIEW_LOGIN_PHONE", ""), os.environ.get("REVIEW_LOGIN_CODE", "")
    if not (mobile and code):
        raise SystemExit("Set REVIEW_LOGIN_PHONE and REVIEW_LOGIN_CODE in this shell first (the server's values).")
    with httpx.Client(base_url=sys.argv[1].rstrip("/"), timeout=30) as client:
        made = seed(client.request, mobile, code)
    print("Sample business made for the review number." if made else "The review number already has a business: nothing changed.")


if __name__ == "__main__":
    main()
