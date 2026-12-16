"""The store-review number's fictional sample business: made once through the API,
never touched again, and no real phone number in it."""

from app.config import settings
from app.review_seed import seed

API = "/api/v1"
REVIEW, CODE = "6000000097", "271828"  # fictional


def test_the_review_number_gets_one_fictional_sample_business(client, monkeypatch):
    monkeypatch.setattr(settings, "review_login_phone", REVIEW)
    monkeypatch.setattr(settings, "review_login_code", CODE)
    assert seed(client.request, REVIEW, CODE) is True
    assert seed(client.request, REVIEW, CODE) is False  # once: a second run changes nothing

    vid = client.post(f"{API}/auth/otp/request", json={"mobile": REVIEW}).json()["verificationId"]
    token = client.post(f"{API}/auth/otp/verify", json={"verificationId": vid, "mobile": REVIEW, "otp": CODE}).json()["token"]
    h = {"Authorization": f"Bearer {token}"}
    [business] = client.get(f"{API}/me/businesses", headers=h).json()
    assert "demo" in str(business).lower()
    customers = client.get(f"{API}/customers", headers=h).json()["items"]
    assert len(customers) == 5 and all(not c.get("mobile") for c in customers)  # nobody real gets a reminder
    owed = {c["full_name"]: client.get(f"{API}/customers/{c['id']}", headers=h).json()["outstanding_amount"]
            for c in customers}
    assert owed == {"Demo Kirana Store": 400, "Sample General Stores": 600, "Test Mart": 200,
                    "Example Traders": 0, "Mock Provision Store": 0}  # open bills
    [beat] = client.get(f"{API}/beats", headers=h).json()
    assert beat["name"] == "Sample Market Road" and len(beat["retailers"]) == 5
    [day] = client.get(f"{API}/beats/today", headers=h).json()  # his own beat, every day
    assert next(r for r in day["retailers"] if r["promise"])["promise"]["amount"] == 400
    stock = {i["name"]: i for i in client.get(f"{API}/stock", headers=h).json()["items"]}
    soap = stock["Sample Soap 100g"]
    assert soap["godown"] == "160.000" and list(soap["vans"].values()) == ["30.000"]  # godown + van
