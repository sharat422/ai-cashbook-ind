# Production Setup — going live for real users

This guide takes the app from "works in testing" to "ready to test with live
users": a persistent database, real AI, and WhatsApp delivery. It documents
**every environment variable** — what it's for, whether it's required, and
exactly how to obtain it.

> The backend degrades gracefully: with a variable blank, that feature falls
> back (heuristic AI, empty receipt draft, in-app-only notifications). Nothing
> crashes. So you can turn features on one at a time.

---

## 0. Two environments: staging vs production

`render.yaml` defines **two independent backends** so test data and real user
data never mix. Each has its own web service, its own PostgreSQL, and its own
`JWT_SECRET` (a token from one is invalid in the other).

| | **Staging** | **Production** |
|---|---|---|
| Service | `smart-cashbook-api` | `smart-cashbook-api-prod` |
| URL | `https://smart-cashbook-api.onrender.com` | `https://ai-cashbook-ind.onrender.com` |
| Database | `smart-cashbook-db-staging` | `smart-cashbook-db-prod` |
| Region | Oregon (US) | Singapore (near India) |
| `DEBUG` | `true` (debug tools) | `false` |
| `APP_ENV` | `staging` | `production` |
| `SMS_PROVIDER` | `mock` (no SMS; test code 123456) | `startmessaging` (real SMS — see §7) |
| Use it for | USA testing now, iterating | India final test + launch |

**Apply both:** Render → **New +** → **Blueprint** → this repo → **Apply**. One
blueprint manages both environments. Set each service's secrets (§4–§6)
separately in its own **Environment** tab.

**Point an app build at an environment — already wired.** `codemagic.yaml`
defines dedicated iOS workflows that each bake the correct backend URL at build
time (via the "Seed .env" step), so you just pick the workflow:

| Codemagic workflow | Builds against | Publishes |
|---|---|---|
| **`ios-staging`** | `https://smart-cashbook-api.onrender.com` | TestFlight |
| **`ios-production`** | `https://ai-cashbook-ind.onrender.com` | TestFlight |
| `android` | staging (default) | APK artifact |

Start a build in Codemagic → choose `ios-staging` (USA testing now) or
`ios-production` (India launch). No env editing needed.

> Both iOS workflows use the **same bundle id**, so their builds land in the
> same TestFlight app — tell them apart via each build's "What to Test" notes.
> For side-by-side installs, give staging its own bundle id
> (`…aismartcashbook.staging`) + App ID/profile in Apple Developer, then set it
> in the `ios-staging` workflow. An `android-production` workflow can be added
> the same way when you distribute Android.

> Migrating from the earlier single-service blueprint? Re-applying creates the
> two new databases; the old `smart-cashbook-db` (if you created it) can be
> deleted — its staging data is disposable.

---

## 1. Environment variables at a glance

> The table below applies to **each** service. Set them per-service (staging and
> production have separate Environment tabs and separate secrets).

Set these on the **Render dashboard** → your `smart-cashbook-api` service →
**Environment** (secrets are `sync: false` in `render.yaml`, so they live only
in the dashboard, never in git). For **local** dev, put them in `backend/.env`.

| Variable | Required? | Auto-set by blueprint | How to get it |
|---|---|---|---|
| `DATABASE_URL` | ✅ Yes | ✅ from the Render Postgres | §2 |
| `JWT_SECRET` | ✅ Yes | ✅ generated | §3 |
| `JWT_EXPIRE_MINUTES` | ✅ (has default) | ✅ `43200` (30d) | — |
| `DEBUG` | ✅ | ✅ `true` | §7 (⚠️ security) |
| `APP_ENV` | ✅ | ✅ `staging` / `production` | §7 |
| `SMS_PROVIDER` | ✅ | ✅ `mock` staging, `startmessaging` production | §7 |
| `STARTMESSAGING_API_KEY` | ✅ Production only (never staging) | ⬜ secret, set in the dashboard | §7 |
| `STARTMESSAGING_TEMPLATE_ID` | Only if StartMessaging gives you one | ⬜ blank | §7 |
| `MESSAGECENTRAL_CUSTOMER_ID`, `MESSAGECENTRAL_KEY` | Optional (production fallback) | ⬜ secret | §7 |
| `REVIEW_LOGIN_PHONE`, `REVIEW_LOGIN_CODE` | For store review / owner abroad (production) | ⬜ secret | §7 |
| `CORS_ORIGINS` | ✅ (has default) | ✅ `*` | — |
| `OPENAI_API_KEY` | Optional | ⬜ blank | §4 |
| `OPENAI_MODEL` | Optional | ✅ `gpt-4o-mini` | — |
| `ANTHROPIC_API_KEY` | Optional | ⬜ blank | §5 |
| `ANTHROPIC_MODEL` | Optional | ✅ `claude-opus-4-8` | — |
| `WHATSAPP_ACCESS_TOKEN` | Optional | ⬜ blank | §6 |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | ⬜ blank | §6 |
| `WHATSAPP_API_VERSION` | Optional | ✅ `v21.0` | — |
| `WHATSAPP_DEFAULT_COUNTRY_CODE` | Optional | ✅ `91` | — |

**App-side (mobile build, `./.env`)** — inlined at build time, rebuild after changes:

| Variable | Purpose |
|---|---|
| `API_BASE_URL` | `https://smart-cashbook-api.onrender.com` (the backend) |
| `WHATSAPP_ENABLED` | `true` to activate the WhatsApp channel in the app (default `false`) |

---

## 2. `DATABASE_URL` — persistent PostgreSQL (required for live users)

SQLite was fine for testing but resets on every redeploy. The updated
`render.yaml` provisions a managed **PostgreSQL** database and injects its
connection string automatically.

**To apply:**
1. Render dashboard → **New +** → **Blueprint** → select this repo → **Apply**.
   Render creates `smart-cashbook-db` (Postgres) and wires `DATABASE_URL` into
   the web service. Tables auto-create on first boot — no migration step.
2. Verify: service **Logs** show a successful start; `…/health` returns
   `{"status":"ok"}`.

*Notes:* The free Postgres plan is 1 GB and is removed ~90 days after creation
— upgrade the DB plan before real production. The code normalizes the
`postgres://` scheme and enables `pool_pre_ping` (see
[backend/app/database.py](backend/app/database.py)).

---

## 3. `JWT_SECRET` — token signing (required)

Auto-generated by Render (`generateValue: true`). Nothing to do. If you ever
rotate it, all existing logins are invalidated (users re-login). Never commit a
real secret.

---

## 4. `OPENAI_API_KEY` — real expense categorization + khata insights

Powers `POST /categorize` and `GET /khata/insights`. Blank → keyword/heuristic
fallback (works, less smart).

1. Go to <https://platform.openai.com> → sign in.
2. **Settings → Billing** → add a small amount of credit (`gpt-4o-mini` is very
   cheap — a few dollars lasts a long time).
3. **API keys → Create new secret key** → copy the `sk-…` value.
4. Render → Environment → set `OPENAI_API_KEY` → **Save** (auto-redeploys).

---

## 5. `ANTHROPIC_API_KEY` — real receipt OCR (Claude vision)

Powers `POST /receipts/scan`. Blank → returns an empty draft to fill manually.

1. Go to <https://console.anthropic.com> → sign in.
2. **Plans & Billing** → add credit.
3. **API Keys → Create Key** → copy the `sk-ant-…` value.
4. Render → Environment → set `ANTHROPIC_API_KEY` → **Save**.

---

## 6. WhatsApp Business Cloud API — outbound notifications

Powers `POST /notifications/whatsapp` (daily summary, reminders). Blank → the
endpoint returns 503 and the app uses the in-app inbox only.

### 6a. Get the credentials (test path — ~15 min)
1. Go to <https://developers.facebook.com> → **My Apps → Create App** → type
   **Business** → finish.
2. In the app, **Add product → WhatsApp → Set up**.
3. Open **WhatsApp → API Setup**. You'll see:
   - a **test phone number** (Meta-provided sender),
   - a **Phone number ID** → this is `WHATSAPP_PHONE_NUMBER_ID`,
   - a **temporary access token** (valid 24h) → this is `WHATSAPP_ACCESS_TOKEN` for testing.
4. Under **"To"**, add your own WhatsApp number as an allowed **recipient** and
   confirm the code (test mode only sends to numbers you've added).
5. Render → Environment → set `WHATSAPP_ACCESS_TOKEN` and
   `WHATSAPP_PHONE_NUMBER_ID` → **Save**.

### 6b. Make it permanent (production path)
- **Permanent token:** Business Settings → **System users** → create a system
  user → **Add assets** (your app) → **Generate token** with
  `whatsapp_business_messaging` + `whatsapp_business_management` scopes. Use
  that as `WHATSAPP_ACCESS_TOKEN` (doesn't expire).
- **Your own sender number:** WhatsApp → **Phone numbers** → add & verify your
  business number; use its Phone number ID.
- **Business verification:** complete Meta Business verification to lift limits.

### 6c. ⚠️ Important WhatsApp policy limit
Free-form **text** messages (what this endpoint sends) only deliver **within a
24-hour window after the user messages your number**. For business-initiated
messages **outside** that window (e.g. a scheduled daily summary), WhatsApp
requires a pre-approved **message template**. For that you'd create/submit a
template in **WhatsApp Manager → Message Templates** and switch the send to the
`template` type. The current MVP send is text — perfect for reminders the user
prompts, and for testing; add templates before relying on unsolicited pushes.

### 6d. Turn it on in the app
The app only calls the endpoint when its **own** flag is on:
1. In the mobile build's `./.env`, set `WHATSAPP_ENABLED=true`.
2. Rebuild the app (env is inlined at build time).
3. Verify: log in, open **Daily Summary → Send summary now** → the message
   arrives on WhatsApp (or check `GET /api/v1/notifications/whatsapp/status`
   returns `{"configured": true}`).

---

## 7. Login codes by SMS (StartMessaging)

The OTP code is the same in every environment (written once, merged dev → main);
only env vars differ, and the code enforces them. **Live SMS only in production, on
main.** **Staging/dev:** `APP_ENV=staging`, `SMS_PROVIDER=mock`: no SMS, no cost, no
StartMessaging key on the service (the server logs an error at start if one is
there, and refuses a real SMS outside production even with
`SMS_PROVIDER=startmessaging`); each code is in the service log and `MASTER_OTP`
123456 also logs in (fictional data only). **Production:** `APP_ENV=production`,
`SMS_PROVIDER=startmessaging` and `STARTMESSAGING_API_KEY`, set in the production
dashboard only; with any other `SMS_PROVIDER` production login fails closed (no
mock, no test code). The app never talks to StartMessaging; the server does.

**Three gates, in order:** Gate 1 — everything on dev/staging in mock mode, tests
pass, report to the owner; no merge to main, no store build. Gate 2 — the owner
approves the Gate 1 report; merge dev → main. Gate 3 — production (pre-launch, not
public, no store submission) with the live env above; the live tests (MANUAL_TESTING
1.10a, 1.10d, 1.10f and the smoke day). If one fails, production stays non-public,
no store build is submitted, and the report gives the provider's error (never the
key or a code). Top up the StartMessaging wallet (₹500) before Gate 3.

Login is by a 6-digit code sent by SMS through **StartMessaging**
(https://startmessaging.com): ₹0.25 per code, sent on StartMessaging's own
DLT-registered route, so no DLT registration or company paperwork of our own.
It's StartMessaging's **OTP API** (`X-API-Key`; `POST /otp/send`, `POST /otp/verify`).
The server makes a random code, StartMessaging sends it and checks it, and only
its `verified: true` logs anyone in. The server keeps each pending login (which
number, StartMessaging's request id, when it expires, 3 tries) in the database,
never the code, so a restart doesn't lose it. At most 3 codes per number every
5 minutes and 20 per IP every 10 minutes; 6 wrong tries since the number's last
login lock it for 30 minutes ("Too many wrong codes"). No code is ever logged
outside mock mode. **No master OTP in production:** `MASTER_OTP` works only with
`SMS_PROVIDER=mock`, so with StartMessaging it's just a wrong code.

1. Sign up at StartMessaging (email + phone), top up the wallet (₹500 is plenty
   to start), and create an API key.
2. Set it as `STARTMESSAGING_API_KEY` in the Render dashboard of the
   **production** service only (never staging, code, `render.yaml`, the app or
   chat). Without it production sends no code and the app says "Could not send
   the code — try again". If an older staging service still has the key, delete it
   there.
3. If your StartMessaging account gives you an OTP template id, set it as
   `STARTMESSAGING_TEMPLATE_ID` too (leave it unset otherwise).
4. Keep the wallet topped up: an empty wallet is the same "Could not send the
   code" for everyone, and the server log has StartMessaging's reply.

One OTP login per India day: the phone keeps the session in the Keychain/Keystore
for the rest of that day (reopening asks for the PIN/fingerprint, if set), and
the server refuses a token after midnight IST (401 `daily_login_required`) until
the next OTP — the 30-day token is for API calls only. An OTP is also asked after
Log out or when access is removed. Cost: about one code per person per working
day (≈ ₹6.50 a person a month at 26 days).

**Fallback: MessageCentral VerifyNow** (never MSG91 or Twilio). Used only when
StartMessaging can't send (down, refused, no key), not when it rate-limits a
number. MessageCentral makes and checks its own 6-digit code. Set
`MESSAGECENTRAL_CUSTOMER_ID` and `MESSAGECENTRAL_KEY` (the key as its dashboard
shows it; the server Base64-encodes it) in the production dashboard; both blank =
no fallback. Built from MessageCentral's v3 API pages and not yet tried against a
live account: include it in the live test (e.g. a wrong StartMessaging key for
one try).

**Store review / owner abroad: one review number.** `REVIEW_LOGIN_PHONE` (10
digits) and `REVIEW_LOGIN_CODE` (6 digits), production dashboard only. That number
gets no SMS and logs in only with that code, from anywhere (no geo/IP block:
Apple/Google reviewers outside India, the owner in the USA). The code works for no
other number; the number is rate-limited and locked like any other (wrong codes
count), and each try is logged (never the code). Rotate it by changing the code in
the dashboard; turn it off by blanking both: it stops at once, even for a code
already asked for. Give its sample data once: from a shell with the same two values
set as environment variables, `cd backend && python -m app.review_seed
https://ai-cashbook-ind.onrender.com` (fictional "Sample Traders (demo)": one beat,
5 shops, open bills, godown + van stock; a second run changes nothing). Put the
number and code in the store review notes only.

Supersedes the OTP section of dev-pack-final-two-sms-otp-applock-2026-11-29.md
and the staging-live-test step of the 14 Dec mock-first pack.

---

## 8. Deploy & verify checklist

1. ☐ `render.yaml` applied → web service + Postgres live.
2. ☐ `…/health` → `{"status":"ok"}`; `…/docs` loads.
3. ☐ Secrets set in Render: (optional) OpenAI, Anthropic, WhatsApp.
4. ☐ App `./.env`: `API_BASE_URL` = the Render URL; `WHATSAPP_ENABLED` as desired; `bypassAuth=false`.
5. ☐ Rebuild the app (codemagic) → install from TestFlight.
6. ☐ Smoke test (see [MANUAL_TESTING.md](MANUAL_TESTING.md) §Regression).
7. ☐ Automated suites green: `npm test` and `cd backend && python -m pytest`.

## 9. Known limitations before "real" production
- **Login codes depend on the StartMessaging wallet** (see §7) — keep it topped up.
- **Uploaded receipt images** live on the instance disk (ephemeral) — move to
  S3/Cloudinary for durability.
- **Free Render** web + DB sleep/expire — move to paid plans for always-on.
- **WhatsApp text** needs the 24h window or an approved template (§6c).
