import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import gst, otp
from ..calc import today_iso
from ..config import settings
from ..database import get_db
from ..errors import AppError
from ..link_limits import client_ip
from ..monitoring import record_failed_login
from ..deps import get_current_membership, require
from ..models import Business, BusinessMember, User, now_iso
from ..rbac import SETTINGS_MANAGE
from ..security import create_access_token, get_current_user
from ..serializers import business_dto
from ..validation import validate_mobile, validate_upi_id

log = logging.getLogger("cashbook.auth")
router = APIRouter(tags=["auth"])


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
def request_otp(body: RequestOtpInput, request: Request, db: Session = Depends(get_db)) -> dict:
    """Send a login code by SMS (SMS_PROVIDER). The challenge is kept in the
    database: a restart doesn't lose it. No code is ever returned to the app."""
    mobile = validate_mobile(body.mobile)  # reject malformed numbers up front
    challenge = otp.request(db, mobile, client_ip(request))
    return {"verificationId": challenge.id, "mobile": mobile}


@router.post("/auth/otp/verify")
def verify_otp(body: VerifyOtpInput, db: Session = Depends(get_db)) -> dict:
    mobile = validate_mobile(body.mobile)  # normalize + validate before lookup
    try:
        otp.verify(db, body.verificationId, mobile, body.otp)
    except AppError as err:
        if err.status_code == 400:
            record_failed_login(mobile)
        raise

    user = db.scalars(select(User).where(User.mobile == mobile)).first()
    if user is None:
        user = User(mobile=mobile)
        db.add(user)
    user.last_otp_verified_date = today_iso()  # only here, after the code checked out
    db.commit()
    db.refresh(user)

    # 30 days (JWT_EXPIRE_MINUTES); the app keeps it in the Keychain/Keystore, so a
    # cold start doesn't need a new code — the PIN/biometric lock is the daily login.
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
