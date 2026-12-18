"""Shared pytest fixtures for the backend end-to-end suite.

These tests exercise the FastAPI app in-process via Starlette's TestClient —
no running server, no network. Every request goes through the real routers,
auth, SQLAlchemy models and SQLite DB, so they are true end-to-end tests of
the backend contract the mobile app depends on.

Isolation strategy: the app resolves the active business from the bearer
token, so each test provisions its OWN user + business (via the `user` /
`make_user` fixtures). That keeps tests independent even though they share one
SQLite database — no cross-test bleed of incomes, customers, ledgers, etc.
"""

import os
import uuid
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

# --- Point the app at an isolated test DB BEFORE importing it. --------------
# The engine is created at import time from these env vars, so they must be set
# first. SMS_PROVIDER=mock uses the mock sender (a random code, hashed); the
# tests fix that code to TEST_OTP below. There is no master OTP.
#
# By default the suite uses a throwaway on-disk SQLite file. To exercise the
# real dialect (and concurrency semantics) set CASHBOOK_TEST_DATABASE_URL to a
# DISPOSABLE Postgres database, e.g.
#   postgresql+psycopg2://postgres:postgres@localhost:5432/cashbook_test
# The suite drops and recreates every table (see the `client` fixture), so this
# must NEVER point at a real/customer database. As a safety rail we refuse any
# non-sqlite URL whose database name does not contain "test".
_TEST_DB_PATH = os.path.join(os.path.dirname(__file__), "test_e2e.db")


def _resolve_test_db_url() -> str:
    override = os.environ.get("CASHBOOK_TEST_DATABASE_URL", "").strip()
    if not override:
        return f"sqlite:///{_TEST_DB_PATH}"
    if not override.startswith("sqlite"):
        # Guard: the DB name (last path segment, minus query) must look like a
        # test DB. This prevents a stray env var from dropping a real database.
        name = override.split("/")[-1].split("?")[0].lower()
        if "test" not in name:
            raise RuntimeError(
                "Refusing to run the destructive test suite against "
                f"{override!r}: the database name must contain 'test'. "
                "Point CASHBOOK_TEST_DATABASE_URL at a disposable DB."
            )
    return override


os.environ["DATABASE_URL"] = _resolve_test_db_url()
os.environ["DEBUG"] = "true"
os.environ["APP_ENV"] = "dev"
os.environ["SMS_PROVIDER"] = "mock"  # never a real SMS from the tests
os.environ["STARTMESSAGING_API_KEY"] = ""
os.environ["MESSAGECENTRAL_CUSTOMER_ID"] = ""
os.environ["REVIEW_LOGIN_PHONE"] = os.environ["REVIEW_LOGIN_CODE"] = ""
os.environ.setdefault("PUBLIC_BASE_URL", "http://testserver")
# Ensure the platform auto-URL logic doesn't override PUBLIC_BASE_URL here.
os.environ.pop("RENDER_EXTERNAL_URL", None)

from fastapi.testclient import TestClient  # noqa: E402
from app.database import Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app import otp as _otp  # noqa: E402

TEST_OTP = "424242"  # the code every test login gets (only here: the server makes a random one)
REAL_NEW_CODE = _otp._new_code
_otp._new_code = lambda: TEST_OTP
_otp.MAX_PER_IP = 10**9  # the suite logs in hundreds of users from one test client (the limit has its own test)


def today_iso() -> str:
    """IST 'today' — matches how the backend computes the current day."""
    from app.calc import today_iso as _today
    return _today()


def days_ago_iso(n: int) -> str:
    from app.calc import IST
    return (datetime.now(IST).date() - timedelta(days=n)).isoformat()


@pytest.fixture(scope="session")
def client():
    """A TestClient bound to a freshly-created schema for the whole session."""
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as c:
        yield c
    Base.metadata.drop_all(bind=engine)
    # Best-effort cleanup of the on-disk test DB.
    try:
        engine.dispose()
        if engine.url.get_backend_name() == "sqlite" and engine.url.database == _TEST_DB_PATH:
            os.remove(_TEST_DB_PATH)
    except OSError:
        pass


def _unique_mobile() -> str:
    """A distinct 10-digit mobile per call so each login is a new user."""
    return str(9_000_000_000 + uuid.uuid4().int % 1_000_000_000)


def _login(client, mobile: str) -> dict:
    """Full OTP handshake → returns Authorization headers for `mobile`."""
    r = client.post("/api/v1/auth/otp/request", json={"mobile": mobile})
    assert r.status_code == 200, r.text
    verification_id = r.json()["verificationId"]
    r = client.post(
        "/api/v1/auth/otp/verify",
        json={"verificationId": verification_id, "mobile": mobile, "otp": TEST_OTP},
    )
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def make_user(client):
    """Factory: provision an authenticated user, optionally with a business.

    Returns a SimpleNamespace(mobile, headers, business) so tests can spin up
    as many independent tenants as they need.
    """

    def _make(
        *,
        with_business: bool = True,
        business_name: str = "Test Traders",
        ai_consent: bool = False,
    ):
        mobile = _unique_mobile()
        headers = _login(client, mobile)
        business = None
        if with_business:
            r = client.post(
                "/api/v1/businesses",
                headers=headers,
                json={
                    "businessName": business_name,
                    "ownerName": "Owner",
                    "businessType": "Retail",
                    "state": "Karnataka",
                    "gstRegistered": False,
                },
            )
            assert r.status_code == 200, r.text
            business = r.json()
        # AI endpoints are gated on AI-processing consent; opt in when asked so
        # AI tests exercise the real paths. Off by default so consent/gate tests
        # start from the real (un-consented) state.
        if ai_consent:
            cr = client.put(
                "/api/v1/consents",
                headers=headers,
                json={"choices": [{"purpose": "ai", "granted": True}]},
            )
            assert cr.status_code == 200, cr.text
        return SimpleNamespace(mobile=mobile, headers=headers, business=business)

    return _make


@pytest.fixture
def user(make_user):
    """The common case: one authenticated user with one onboarded business.

    Grants AI consent so AI-powered endpoints (gated on it) work; tests that
    need the un-consented state call `make_user(ai_consent=False)` directly.
    """
    return make_user(ai_consent=True)


@pytest.fixture(autouse=True)
def _fresh_link_limits():
    """The statement-link rate limits (ST8) are per process; every test starts
    with empty windows, as one real minute would give."""
    from app import link_limits
    link_limits.reset()
    yield
