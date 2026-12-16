import json
import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..calc import today_iso

from ..ai import (
    CASHBOOK_TRANSCRIBE_PROMPT,
    categorize_text,
    parse_expense,
    parse_transaction,
    prepare_receipt_image,
    price_list_page,
    scan_price_list,
    scan_receipt,
    transcribe_audio,
)
from ..config import settings
from ..database import get_db
from ..deps import require, require_ai_consent
from ..errors import AppError
from ..rbac import ENTRY_CREATE, SETTINGS_MANAGE
from ..models import AiDecision, Business

log = logging.getLogger("cashbook.ai")
router = APIRouter(tags=["ai"])


def _transcribe_or_raise(audio: UploadFile, language: str | None) -> str:
    """Read + transcribe an uploaded clip, mapping failures to human 4xx/5xx.

    Shared by the khata (/voice/parse) and expense (/voice/parse-expense) voice
    endpoints so both surface the same friendly errors and log the real reason.
    """
    audio_bytes = audio.file.read(20 * 1024 * 1024 + 1)
    if len(audio_bytes) > 20 * 1024 * 1024:
        raise HTTPException(413, "Audio must be 20 MB or smaller.")
    if not audio_bytes:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Empty audio.")

    filename = audio.filename or "audio.m4a"

    def _run(lang: str | None) -> str:
        return transcribe_audio(
            audio_bytes, filename,
            language=lang or None,  # explicit language, or Whisper auto-detect
            prompt=CASHBOOK_TRANSCRIBE_PROMPT,  # bias toward amounts/currency
        )

    try:
        transcript = _run(language)
        # Forcing the wrong language (e.g. the user has "Telugu" set but speaks
        # Hinglish) often yields an empty transcript — retry with auto-detect so
        # a language mismatch doesn't read as "didn't catch that".
        if not transcript and language:
            log.info("empty transcript for language=%s; retrying with auto-detect", language)
            transcript = _run(None)
    except Exception as exc:  # noqa: BLE001
        # Always record WHY on the server — without this the real Whisper error
        # (undecodable audio vs. auth vs. upstream outage) is invisible.
        log.exception(
            "voice transcribe failed: filename=%s bytes=%d content_type=%s language=%s",
            audio.filename, len(audio_bytes), audio.content_type, language,
        )
        reason = f"{type(exc).__name__}: {exc}"
        # OpenAI rejects undecodable / too-short / too-large audio with a 4xx —
        # a client audio problem the user fixes by re-recording (map to 422).
        upstream_status = getattr(exc, "status_code", None)
        is_bad_audio = isinstance(upstream_status, int) and 400 <= upstream_status < 500
        if is_bad_audio:
            detail = "Didn't catch clear audio — please try again, or type it instead."
            code = status.HTTP_422_UNPROCESSABLE_ENTITY
        else:
            detail = "Couldn't transcribe the audio. Please try again, or type it instead."
            code = status.HTTP_502_BAD_GATEWAY
        if settings.debug:  # staging: surface the reason in the app's error log
            detail = f"{detail} [{reason[:300]}]"
        raise HTTPException(code, detail) from exc

    if not transcript:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Didn't catch any speech — please try again.",
        )
    return transcript


class CategorizeBody(BaseModel):
    text: str = Field(min_length=1, max_length=5000)


class ParseTransactionBody(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    # Client's local date (YYYY-MM-DD); defaults to server UTC today.
    today: str | None = None
    # The app's language: the customer's name comes back in its script.
    language: str | None = Field(default=None, max_length=20)


@router.post("/parse-transaction")
def parse_transaction_route(
    body: ParseTransactionBody,
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    """Turn a spoken/typed sentence (any of several Indian languages) into a
    structured transaction: {customer_name, type, amount, category, date}."""
    today = body.today or today_iso()
    result = parse_transaction(body.text, today, body.language)

    db.add(AiDecision(
        business_id=business.id,
        kind="voice_transaction",
        input_text=body.text,
        output_json=json.dumps(result),
        confidence=result.get("confidence"),
    ))
    db.commit()
    return result


@router.post("/voice/parse")
def voice_parse_route(
    audio: UploadFile = File(...),
    today: str | None = Form(None),
    language: str | None = Form(None),
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    """The multilingual voice 'agent': transcribe spoken audio (Whisper
    auto-detects the language) then parse it into a structured transaction.
    Returns the parse result plus the raw `transcript` so the app can show what
    was heard for confirmation/editing before saving."""
    day = today or today_iso()
    transcript = _transcribe_or_raise(audio, language)

    result = parse_transaction(transcript, day)
    result["transcript"] = transcript

    db.add(AiDecision(
        business_id=business.id,
        kind="voice_parse",
        input_text=transcript,
        output_json=json.dumps(result),
        confidence=result.get("confidence"),
    ))
    db.commit()
    return result


# --- Expense voice/text parser (separate from the khata transaction parser) ---

class ParseExpenseBody(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    today: str | None = None
    language: str | None = None


# parse_expense reports confidence as a tier; store a numeric proxy in the audit
# log (whose column is a float).
_CONFIDENCE_SCORE = {"high": 0.9, "medium": 0.6, "low": 0.3}


def _log_expense_decision(db: Session, business: Business, transcript: str, result: dict) -> None:
    db.add(AiDecision(
        business_id=business.id,
        kind="expense_parse",
        input_text=transcript,
        output_json=json.dumps(result),
        confidence=_CONFIDENCE_SCORE.get(result.get("confidence"), None),
    ))
    db.commit()


@router.post("/parse-expense")
def parse_expense_route(
    body: ParseExpenseBody,
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    """Extract a structured expense from typed/spoken text (any language),
    flagging uncertain fields for confirmation. Feeds the Add Expense form."""
    today = body.today or today_iso()
    result = parse_expense(body.text, today, language=body.language)
    _log_expense_decision(db, business, body.text, result)
    return result


@router.post("/voice/parse-expense")
def voice_parse_expense_route(
    audio: UploadFile = File(...),
    today: str | None = Form(None),
    language: str | None = Form(None),
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    """Transcribe spoken audio then extract a structured expense. Returns the
    parse result plus the raw `raw_transcript` so the app can show what was heard
    and let the user confirm the flagged fields before saving."""
    day = today or today_iso()
    transcript = _transcribe_or_raise(audio, language)
    result = parse_expense(transcript, day, language=language)
    _log_expense_decision(db, business, transcript, result)
    return result


@router.post("/categorize")
def categorize(
    body: CategorizeBody,
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    category, confidence = categorize_text(body.text)
    result = {"category": category, "confidence": confidence}

    db.add(AiDecision(
        business_id=business.id,
        kind="categorization",
        input_text=body.text,
        output_json=json.dumps(result),
        confidence=confidence,
    ))
    db.commit()
    return result


@router.post("/receipts/scan")
def scan(
    receipt: UploadFile = File(...),
    business: Business = Depends(require(ENTRY_CREATE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    raw = receipt.file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The receipt photo was empty. Please retake it.")
    image_b64, media_type = prepare_receipt_image(raw, receipt.content_type)

    result = scan_receipt(image_b64, media_type)

    db.add(AiDecision(
        business_id=business.id,
        kind="receipt_scan",
        input_text=receipt.filename,
        output_json=json.dumps(result),
        confidence=None,
    ))
    db.commit()
    return result


MAX_PRICE_LIST_PAGES = 10
MAX_PRICE_LIST_BYTES = 20 * 1024 * 1024  # a request to the vision model is capped at 32 MB


@router.post("/items/price-list/scan")
def scan_price_list_pages(
    pages: list[UploadFile] = File(...),
    business: Business = Depends(require(SETTINGS_MANAGE)),
    _ai: None = Depends(require_ai_consent),
    db: Session = Depends(get_db),
) -> dict:
    """I2: photos of a printed price list (or a PDF), all pages read in one go
    into ONE draft of item rows with a confidence each. Nothing is saved: the
    owner checks the draft on the phone and it goes in through the I1 import."""
    if not 1 <= len(pages) <= MAX_PRICE_LIST_PAGES:
        raise AppError(422, "price_list_pages", f"Add 1 to {MAX_PRICE_LIST_PAGES} pages.",
                       max=MAX_PRICE_LIST_PAGES)
    content, total = [], 0
    for page in pages:
        raw = page.file.read()
        if not raw:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "A page was empty. Please retake it.")
        total += len(raw)
        if total > MAX_PRICE_LIST_BYTES:
            raise HTTPException(413, "The pages are larger than 20 MB together. Send fewer or smaller pages.")
        content.append(price_list_page(raw, page.content_type))
    result = scan_price_list(content)
    db.add(AiDecision(business_id=business.id, kind="price_list_scan",
                      input_text=", ".join(p.filename or "page" for p in pages)[:500],
                      output_json=json.dumps(result), confidence=None))
    db.commit()
    return result
