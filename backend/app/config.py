import os
import re

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Backend configuration, loaded from environment / the `.env` file."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    database_url: str = "sqlite:///./cashbook.db"

    jwt_secret: str = "dev-secret-change-me"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 30  # 30 days

    # Fernet key(s) for application-level field encryption (see app/crypto.py).
    # Comma-separated for rotation ("newkey,oldkey"). Required in production;
    # a dev fallback is used when blank and DEBUG is on.
    app_encryption_key: str = ""

    public_base_url: str = "http://10.0.2.2:8000"

    gst_stock_enabled: bool = False
    debug: bool = True

    # Which deployment this is: dev (local), staging or production. Login codes follow
    # it (app/otp.py), enforced in code: only production sends a real SMS, and only with
    # SMS_PROVIDER=startmessaging; otherwise production login fails closed. Dev and
    # staging never send one (they refuse even with SMS_PROVIDER=startmessaging).
    app_env: str = "dev"
    # The sender: mock (dev, staging: no SMS, the code goes to the server log and
    # MASTER_OTP works) or startmessaging (production). Blank: startmessaging in
    # production, mock elsewhere.
    sms_provider: str = ""
    startmessaging_api_key: str = ""  # production server env only
    startmessaging_template_id: str = ""  # only if your StartMessaging account asks for one
    # Fallback, only when StartMessaging can't send (production): MessageCentral VerifyNow
    # (it makes and checks its own code). Both blank = no fallback. Never MSG91 or Twilio.
    messagecentral_customer_id: str = ""
    messagecentral_key: str = ""  # the key from its dashboard, as shown (the server Base64-encodes it)
    # Staging's test code (e.g. 123456): only in mock mode outside production, fictional data only.
    master_otp: str = ""
    # Store review / owner abroad: ONE number that logs in with ONE fixed 6-digit code,
    # no SMS. Production env only; blank both to turn it off. Rate-limited, locked and
    # logged like any number.
    review_login_phone: str = ""
    review_login_code: str = ""

    openai_api_key: str = ""
    openai_model: str = "gpt-4o-mini"
    # Ask AI chatbot (app/chatbot): model for the tool-calling loop and the cap
    # on tokens the model may generate per LLM call.
    chatbot_model: str = "gpt-4o-mini"
    # Telugu/Tamil/Malayalam: gpt-4o-mini made factual errors in words there
    # ("no debt" for a customer who owes, wrong dates); gpt-4o did not.
    chatbot_model_regional: str = "gpt-4o"
    chatbot_max_tokens: int = 300
    # v1 limits per merchant (business): questions per rolling hour, and Muse
    # seconds per IST day for Ask AI voice (voice entry is not capped).
    chatbot_questions_per_hour: int = 30
    chatbot_voice_seconds_per_day: int = 600
    # Speech-to-text model for voice entry. whisper-1 auto-detects the spoken
    # language (Hindi/Telugu/Tamil/…); swap for gpt-4o-transcribe when preferred.
    openai_transcribe_model: str = "whisper-1"

    anthropic_api_key: str = ""
    anthropic_model: str = "claude-opus-4-8"
    # Used once if ANTHROPIC_MODEL returns 404 (retired or mistyped id), so
    # receipt OCR keeps working while the config is fixed.
    anthropic_fallback_model: str = "claude-sonnet-5-5"

    # --- Meta Model API — Muse Voice Transcribe (primary speech-to-text) ---
    # Voice entry transcribes via Muse first, falling back to OpenAI Whisper
    # (openai_transcribe_model) if Muse is unconfigured or errors. Blank key =
    # Muse disabled → Whisper is used directly.
    meta_model_api_key: str = ""
    meta_model_base_url: str = "https://api.meta.ai/v1"
    muse_transcribe_model: str = "muse-voice-transcribe-1.0"

    # --- WhatsApp Business Cloud API (server-side notification delivery) ---
    # Blank = feature disabled; the /notifications/whatsapp endpoint returns 503
    # and the app treats WhatsApp as unavailable (falls back to the in-app inbox).
    whatsapp_access_token: str = ""
    whatsapp_phone_number_id: str = ""
    whatsapp_api_version: str = "v21.0"
    # Country code prepended to bare 10-digit recipients (India by default).
    whatsapp_default_country_code: str = "91"
    # Server-sent statements (ST1): only Meta's approved UTILITY template, by
    # name. Blank, or not APPROVED in the WhatsApp Business account = server
    # sends stay off and the app opens WhatsApp on the owner's phone instead.
    whatsapp_business_account_id: str = ""
    whatsapp_statement_template: str = ""
    # The Firebase project's service-account key (JSON), for OS push (app/push.py). Blank: push off.
    fcm_service_account: str = ""
    whatsapp_template_language: str = "en"
    # Delivery statuses come back on the webhook: Meta signs them with the
    # app secret; the verify token answers Meta's subscribe check.
    whatsapp_app_secret: str = ""
    whatsapp_verify_token: str = ""
    # The hourly job that runs monthly statement schedules (ST7) sends this.
    cron_secret: str = ""

    # Email (AC2: accountant invites by email). Without a host and a From
    # address, email invites are refused (503) instead of half-made.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    mail_from: str = ""

    cors_origins: str = "*"

    # --- Breach detection & alerting (see app/monitoring.py) ---
    # Sentry DSN → real-time email alerts for unhandled errors + security events.
    sentry_dsn: str = ""
    # Owner number for WhatsApp security alerts (SMS-like). Blank disables it.
    owner_alert_mobile: str = ""
    # Anomaly thresholds (count within window seconds → one alert per crossing).
    failed_login_window_s: int = 300
    failed_login_threshold: int = 20            # global spike (all accounts)
    failed_login_per_mobile_threshold: int = 6  # targeted brute force
    account_error_window_s: int = 300
    account_error_threshold: int = 30           # 4xx/5xx from one account
    export_window_s: int = 3600
    export_threshold: int = 15                  # data exports from one account

    # --- Request rate limiting (see app/monitoring.py + main.py middleware) ---
    # Rejects (429) callers that exceed a rolling per-window budget. Auth/OTP
    # paths get a stricter budget to blunt credential-stuffing / OTP brute force.
    # Disabled automatically when DEBUG is on (local dev, tests, staging).
    rate_limit_enabled: bool = True
    rate_limit_window_s: int = 60
    rate_limit_per_ip: int = 120        # general requests / window / IP
    rate_limit_per_user: int = 240      # general requests / window / account
    rate_limit_auth_per_ip: int = 15    # requests / window / IP on auth paths

    @model_validator(mode="after")
    def _login_codes(self) -> "Settings":
        if self.app_env not in ("dev", "staging", "production"):
            raise ValueError("APP_ENV must be 'dev', 'staging' or 'production'")
        if not self.sms_provider:
            self.sms_provider = "startmessaging" if self.app_env == "production" else "mock"
        if self.sms_provider not in ("mock", "startmessaging"):
            raise ValueError("SMS_PROVIDER must be 'mock' or 'startmessaging'")
        if bool(self.review_login_phone) != bool(self.review_login_code):
            raise ValueError("REVIEW_LOGIN_PHONE and REVIEW_LOGIN_CODE go together: set both or neither")
        if self.review_login_phone and not (re.fullmatch(r"[6-9]\d{9}", self.review_login_phone)
                                            and re.fullmatch(r"\d{6}", self.review_login_code)):
            raise ValueError("REVIEW_LOGIN_PHONE is a 10-digit mobile and REVIEW_LOGIN_CODE a 6-digit code")
        return self

    @model_validator(mode="after")
    def _production_secrets(self) -> "Settings":
        if not self.debug:
            if len(self.jwt_secret) < 32 or self.jwt_secret == "dev-secret-change-me":
                raise ValueError("Production requires a JWT_SECRET of at least 32 characters")
            if self.jwt_algorithm != "HS256":
                raise ValueError("This deployment supports HS256 tokens only")
            if not self.app_encryption_key:
                raise ValueError(
                    "Production requires APP_ENCRYPTION_KEY (a Fernet key) for "
                    "field-level encryption. Generate one with: python -c "
                    "\"from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())\""
                )
        return self

    @model_validator(mode="after")
    def _use_render_external_url(self) -> "Settings":
        """On Render the platform injects RENDER_EXTERNAL_URL (the public
        https://<name>.onrender.com address). Prefer it for building absolute
        attachment URLs unless PUBLIC_BASE_URL was set explicitly."""
        render_url = os.environ.get("RENDER_EXTERNAL_URL")
        if render_url and "PUBLIC_BASE_URL" not in os.environ:
            self.public_base_url = render_url
        return self


def validate_deployment(config: Settings, expected: str | None = None) -> None:
    """Check the deployment target independently of the supplied settings."""
    if expected is not None and (expected not in ("production", "staging") or config.app_env != expected):
        raise ValueError("APP_ENV does not match the deployment target")
    if config.app_env == "production":
        if config.debug or config.master_otp:
            raise ValueError("Production requires DEBUG=false and no MASTER_OTP")
        if config.sms_provider != "startmessaging" or not config.startmessaging_api_key.strip():
            raise ValueError("Production requires SMS_PROVIDER=startmessaging and STARTMESSAGING_API_KEY")
        if bool(config.messagecentral_customer_id.strip()) != bool(config.messagecentral_key.strip()):
            raise ValueError("Configure both MessageCentral fallback credentials or neither")
    elif config.app_env == "staging":
        if not config.debug or config.sms_provider != "mock" or any((
            config.startmessaging_api_key, config.messagecentral_customer_id, config.messagecentral_key
        )):
            raise ValueError("Staging requires DEBUG=true, mock SMS and no SMS credentials")


settings = Settings()
validate_deployment(settings, os.environ.get("EXPECTED_APP_ENV"))
