# Bolcash pilot release checklist

All items below require manual sign-off. This is a runbook, not evidence of a deployment.
Record the candidate commit, app version and build numbers, environment, reviewer, date,
and a link to redacted evidence for each section. Use fabricated data until sign-off.
Keep signing keys, tokens, user data, receipt contents and raw environment dumps out of evidence.

## 1. Access and environment

- [ ] Name an incident lead, release operator and backup operator. Verify MFA and recovery access
  for source control, CI, signing, Play, Apple, hosting, database, storage and monitoring.
  Remove departed users and confirm least privilege. Test revocation on a signed-in device.
- [ ] Review the candidate diff, clean CI results, dependencies and migration plan. Confirm
  separate staging and production databases, volumes, encryption keys, JWT secrets and accounts.
  Verify the actual hosting start command includes the correct EXPECTED_APP_ENV.
- [ ] Staging uses APP_ENV=staging, DEBUG=true and mock SMS without live SMS credentials.
  Keep staging private and synthetic. Production uses APP_ENV=production, DEBUG=false,
  SMS_PROVIDER=startmessaging, STARTMESSAGING_API_KEY and no MASTER_OTP. Check provider
  account status, template if required and both MessageCentral settings if using fallback.
  Validate any review login is restricted to an isolated demo account and revoke after review.
- [ ] Verify JWT and encryption key rotation and recovery, allowed CORS origins and public HTTPS
  URL. Confirm enabled AI, push, WhatsApp, webhook and scheduled jobs have server-only credentials,
  consent, failure alerts and appropriate limits. Disable unused integrations.
- [ ] Keep GST_STOCK_ENABLED off pending accountant and distributor acceptance of printed samples,
  rounding, returns and exports. Avoid double entry across invoicing systems.

## 2. Private storage, backup and isolated recovery

- [ ] Provision an encrypted durable volume and set PRIVATE_RECEIPT_DIR to its absolute private
  path. The checked-in blueprint declares no disk. Verify mount, capacity, access permissions
  and persistence across restart and replacement. Ensure every serving instance sees the files.
  Inventory legacy uploads, back them up and verify access after migration. Neither directory
  may be web mounted. Test anonymous, wrong-business, revoked and authorized reads.
- [ ] Agree on recovery point and time objectives, retention and restore owners. Enable encrypted
  PostgreSQL backups and point-in-time recovery. Back up private and legacy files consistently
  with the database, keep a separate protected copy and escrow all required key versions.
  Verify schedules, last successful backup, integrity and failure notifications.
- [ ] Restore a matched synthetic database, document snapshot and keys into a new isolated
  environment with outbound providers, webhooks and jobs disabled. Record elapsed time and
  latest restored transaction. Run python -m scripts.reconcile from backend against that copy.
  Compare balances, one receipt checksum, stock lots, movements and audit history. Repeat tenant
  and role checks. Record discrepancies, clean up the copy and retest after any repair.

## 3. Signed builds

- [ ] In a clean build checkout set RELEASE_TARGET=production and supply API_BASE_URL explicitly
  as https://ai-cashbook-ind.onrender.com. Run node scripts/release-env.cjs --seed to create
  the root .env from the example (overwrites .env), then node scripts/release-env.cjs to verify.
  For internal staging only, explicitly select staging and https://smart-cashbook-api.onrender.com.
  Remove any alternate ENVFILE and check for a stale iOS /tmp/envfile override.
- [ ] Verify missing, HTTP, unapproved and staging-in-production origins fail before signing.
  Review the exact origin with the hosting owner. Check the actual installed release's first
  API request and TLS validation on each platform without recording payloads or credentials.
- [ ] Verify Android AAB upload certificate fingerprint, package ID and version code. Check
  iOS distribution identity, team, profile, entitlements, bundle ID and build number. Confirm
  release mode, no debug signing, no bundled secrets, and retain artifact hashes, symbols
  and mapping files. Keep internal builds separated from store candidates.

## 4. Device and accounting acceptance

- [ ] Use a 320–360 dp Android and an iPhone with enlarged text in Telugu, Hindi and English.
  Ask native speakers to review financial wording and check truncation, navigation and accessibility.
- [ ] Create two shops. Assign one to a rep. Verify rep access only to the assigned shop,
  owner reports restricted, accountant read-only and business switching clears previous data.
- [ ] Save ₹100.50 against ₹500, cut connectivity, restart, reconnect and retry once.
  Expect one payment and ₹399.50 outstanding. Reconcile a UPI claim separately.
  Compare same-time visits on the beat screen, history and weekly report.
- [ ] Close the route, separating physical cash from UPI and bank. Resolve a mismatch with
  an audit trail and compare Khata, reports and daily close using their documented definitions.
- [ ] Load fresh and expired lots. Verify expired pieces remain physical but cannot be sold
  or used as freebies. Force a shortage during offline sync, correct the draft and verify one posting.
  With GST integration under isolated review, check 100 → 90 → replay 90 → return two 92 →
  value-only adjustment 92. Check invoice, receipt and export uniqueness.

## 5. Monitoring, rollback and go/no-go

- [ ] Test alert routing for startup failures, 5xx, latency, OTP failure, access anomalies,
  sync backlog, duplicates, reconciliation errors, database and volume capacity and failed backups.
  Inspect a synthetic crash and confirm logs and reports omit tokens, phone numbers, amounts,
  receipt URLs and document contents. Record baseline, thresholds and on-call contact.
- [ ] Rehearse rollback in isolation. Keep the prior compatible server artifact, config, schema
  plan and signed app build. For leakage, duplicates, unreconciled balances or data loss,
  halt rollout and affected writes, preserve queues and audit evidence, disable affected features
  and notify the incident lead. Check compatibility with installed clients before reverting.
  Avoid destructive schema rollback. Restore into a separate environment if needed,
  reconcile intervening transactions and obtain approval before cutover or replay.
- [ ] Verify login, tenant access, receipt retrieval, balances, stock and queue replay after
  rollback. Record recovery time, data loss and sign-off. For mobile, halt staged rollout
  and prepare a compatible higher-version corrective build.
- [ ] Start with one distributor and two reps alongside existing books. Compare every close
  for five working days. Require successful device and recovery checks, zero unexplained
  discrepancies, unauthorized access or duplicate postings before expansion.
