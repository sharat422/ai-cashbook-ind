import logging
import secrets
import time
import threading
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import gst
from ..config import settings
from ..database import get_db
from ..monitoring import record_failed_login
from ..deps import get_current_membership, require
from ..models import Business, BusinessMember, User, now_iso
from ..rbac import SETTINGS_MANAGE
from ..security import create_access_token, get_current_user
from ..serializers import business_dto
from ..validation import validate_mobile, validate_upi_id

log = logging.getLogger("cashbook.auth")
router = APIRouter(tags=["auth"])

# In-memory OTP store (dev). Swap for Redis + a real SMS provider in production.
_OTP_STORE: dict[str, dict] = {}
_OTP_LOCK = threading.Lock()
OTP_TTL_SECONDS = 300
OTP_MAX_ATTEMPTS = 5
# This development implementation is process-local. Production requests fail
# closed until a shared challenge store and SMS provider are installed.



class RequestOtpInput(BaseModel):
    mobile: str


class VerifyOtpInput(BaseModel):
    verificationId: str = Field(min_length=1, max_length=80)
    mobile: str = Field(min_length=1, max_length=30)
    otp: str = Field(pattern=r"^\d{6}$")


class CreateBusinessInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    businessName: str = Field(min_length=1, max_length=200)
    ownerName: str = Field(min_length=1, max_length=200)
    businessType: str = Field(min_length=1, max_length=60)
    state: str = Field(min_length=1, max_length=80)
    gstRegistered: bool = False
    gstin: str | None = Field(default=None, max_length=20)


@router.post("/auth/otp/request")
def request_otp(body: RequestOtpInput) -> dict:
    mobile = validate_mobile(body.mobile)  # reject malformed numbers up front
    if not settings.debug:
        raise HTTPException(503, "SMS authentication is not configured. Contact support.")
    verification_id = f"otp-{uuid.uuid4().hex}"
    otp = f"{secrets.randbelow(1_000_000):06d}"
    now = time.monotonic()
    with _OTP_LOCK:
        expired = [key for key, record in _OTP_STORE.items() if record["expires"] <= now]
        for key in expired:
            del _OTP_STORE[key]
        if sum(r["mobile"] == mobile for r in _OTP_STORE.values()) >= 5:
            raise HTTPException(429, "Too many OTP requests. Try again in five minutes.")
        if len(_OTP_STORE) >= 10000:
            raise HTTPException(429, "Please try again later.")
        _OTP_STORE[verification_id] = {"mobile": mobile, "otp": otp,
                                       "expires": now + OTP_TTL_SECONDS, "attempts": 0}
    return {"verificationId": verification_id, "mobile": mobile}


@router.post("/auth/otp/verify")
def verify_otp(body: VerifyOtpInput, db: Session = Depends(get_db)) -> dict:
    mobile = validate_mobile(body.mobile)  # normalize + validate before lookup
    if not settings.debug:
        raise HTTPException(503, "SMS authentication is not configured. Contact support.")
    with _OTP_LOCK:
        record = _OTP_STORE.get(body.verificationId)
        if (record is None or record["mobile"] != mobile
                or record["expires"] <= time.monotonic()
                or record["attempts"] >= OTP_MAX_ATTEMPTS):
            record_failed_login(mobile)
            raise HTTPException(400, "Invalid or expired OTP. Request a new code.")
        record["attempts"] += 1
        master_ok = settings.debug and secrets.compare_digest(body.otp, settings.master_otp)
        if not master_ok and not secrets.compare_digest(record["otp"], body.otp):
            record_failed_login(mobile)
            raise HTTPException(400, "Invalid OTP. Please try again.")
        del _OTP_STORE[body.verificationId]

    user = db.scalars(select(User).where(User.mobile == mobile)).first()
    if user is None:
        user = User(mobile=mobile)
        db.add(user)
        db.commit()
        db.refresh(user)

    token = create_access_token(user.id)
    return {"token": token, "user": {"id": user.id, "mobile": user.mobile}}


@router.post("/businesses")
def create_business(
    body: CreateBusinessInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    # The app is single-business per user. If one already exists (e.g. a
    # returning user who briefly landed on onboarding before /businesses/me
    # resolved), return it instead of creating a duplicate that would split
    # their data across two businesses.
    existing = db.scalars(
        select(Business).where(Business.user_id == user.id)
    ).first()
    if existing is not None:
        return business_dto(existing)

    business = Business(
        user_id=user.id,
        business_name=body.businessName,
        owner_name=body.ownerName,
        business_type=body.businessType,
        state=body.state,
        gst_registered=body.gstRegistered,
        gstin=gst.seller_gstin(body.gstin, body.state),
    )
    db.add(business)
    db.flush()  # assign business.id before creating the membership
    # Seed the creator as the owner member — the basis of RBAC.
    db.add(
        BusinessMember(
            business_id=business.id, user_id=user.id, role="owner", status="active"
        )
    )
    db.commit()
    db.refresh(business)
    return business_dto(business)


@router.get("/businesses/me")
def my_business(
    membership: tuple[Business, str] = Depends(get_current_membership),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    business, role = membership
    # Opening a business: remember when, for the CA's business picker (AC3).
    member = db.scalars(select(BusinessMember).where(
        BusinessMember.business_id == business.id, BusinessMember.user_id == user.id)).first()
    if member is not None:
        member.last_opened_at = now_iso()
        db.commit()
    # The caller's role drives client-side UI gating (server still enforces).
    return {**business_dto(business), "role": role}


@router.get("/me/businesses")
def my_businesses(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """Every business this user may open: only active memberships, so a revoked
    one is gone at once and a business that never assigned them never shows.
    The app sends the chosen one as X-Business-Id. With more than one, the app
    shows a picker after login (AC3): business, owner, when they last opened it."""
    rows = db.execute(
        select(Business, BusinessMember.role, BusinessMember.last_opened_at)
        .join(BusinessMember, BusinessMember.business_id == Business.id)
        .where(BusinessMember.user_id == user.id, BusinessMember.status == "active")
        .order_by(BusinessMember.created_at.asc())
    ).all()
    return [{"id": b.id, "businessName": b.business_name, "ownerName": b.owner_name, "role": role,
             "lastOpenedAt": opened} for b, role, opened in rows]


class UpdateBusinessInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    businessName: str | None = Field(default=None, min_length=1, max_length=200)
    ownerName: str | None = Field(default=None, min_length=1, max_length=200)
    businessType: str | None = Field(default=None, min_length=1, max_length=60)
    state: str | None = Field(default=None, min_length=1, max_length=80)
    gstRegistered: bool | None = None
    gstin: str | None = Field(default=None, max_length=20)  # "" clears it
    address: str | None = Field(default=None, max_length=300)  # printed on GST invoices; "" clears it
    upiId: str | None = Field(default=None, max_length=60)  # name@bank for payment QRs; "" clears it
    upiPayeeName: str | None = Field(default=None, max_length=100)  # "" = the business name
    recordVisitLocation: bool | None = None  # W7, owner only


@router.patch("/businesses/me")
def update_business(
    body: UpdateBusinessInput,
    business: Business = Depends(require(SETTINGS_MANAGE)),
    db: Session = Depends(get_db),
) -> dict:
    """Let the owner correct their business/account details. Only provided
    fields change."""
    if body.businessName is not None:
        business.business_name = body.businessName
    if body.ownerName is not None:
        business.owner_name = body.ownerName
    if body.businessType is not None:
        business.business_type = body.businessType
    if body.state is not None:
        business.state = body.state
    if body.gstRegistered is not None:
        business.gst_registered = body.gstRegistered
    if body.address is not None:
        business.address = body.address or None
    if body.upiId is not None:
        business.upi_id = validate_upi_id(body.upiId)
    if body.upiPayeeName is not None:
        business.upi_payee_name = body.upiPayeeName or None
    if body.recordVisitLocation is not None:
        business.record_visit_location = body.recordVisitLocation
    if body.gstin is not None or body.state is not None:
        # Re-check on a state change too: the GSTIN's state must still match.
        business.gstin = gst.seller_gstin(
            business.gstin if body.gstin is None else body.gstin, business.state)
    db.commit()
    db.refresh(business)
    return business_dto(business)
