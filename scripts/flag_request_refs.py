"""One-off: find the UPI payments saved with the payment request's own SCB…
reference (an older app's Mark received) instead of the retailer's UTR, and
flag them "UTR missing", so they show in Reconciliation → Missing UTR for the
owner to add the real 12-digit UTR (PATCH …/ledger/{entry_id}/utr). Until then
they can't match a bank line.

  cd backend && .venv/Scripts/python.exe ../scripts/flag_request_refs.py [--dry-run]

Uses the server's DATABASE_URL (backend/.env). Run by hand, once per database;
running it again changes nothing. References are encrypted, so it reads each
payment (not a SQL filter). The fake reference stays until the UTR replaces it.
"""
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from sqlalchemy import select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.models import Customer, LedgerEntry  # noqa: E402
from app.routers.customers import REQUEST_REF_RE  # noqa: E402


def flag(db: Session, dry_run: bool = False) -> dict:
    found: Counter[str] = Counter()
    rows = db.execute(select(LedgerEntry, Customer.business_id).join(Customer, Customer.id == LedgerEntry.customer_id)
                      .where(LedgerEntry.type == "payment", LedgerEntry.utr_missing.is_not(True))).all()
    for e, business_id in rows:
        if (e.payment_method or "").lower() == "upi" and e.reference_number and REQUEST_REF_RE.match(e.reference_number):
            found[business_id] += 1
            if not dry_run:
                e.utr_missing = True
    if not dry_run:
        db.commit()
    return {"flagged": sum(found.values()), "businesses": dict(found)}


if __name__ == "__main__":
    from app.database import SessionLocal

    with SessionLocal() as session:
        result = flag(session, dry_run="--dry-run" in sys.argv)
    print(("Would flag" if "--dry-run" in sys.argv else "Flagged"), result["flagged"],
          "UPI payment(s) saved with the request's SCB… reference, in", len(result["businesses"]), "business(es).")
