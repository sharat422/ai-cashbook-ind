# Private receipt rollout and recovery

## Before accepting real data

1. Keep uploads paused. Use synthetic records throughout rehearsal. Back up the database, the old uploads directory and the private volume as one consistent snapshot. Verify a restore into an isolated environment. Require durable, access-restricted storage shared by every API instance, encryption, capacity monitoring and a tested recovery owner.
2. Block public object and directory access at the proxy, bucket and CDN. Purge any cached copies. Route /uploads/{name} only to the authenticated application with no edge caching. Remove any old static-serving instances before traffic resumes. Protect request logs and redact authorization headers.
3. Run the API from backend/ with PRIVATE_RECEIPT_DIR explicitly set to the private durable directory. The local default is backend/private-receipts. Keep backend/uploads private for the transition. Neither directory may be web served, including during rollback. Only the API service account and approved maintenance operators should have access. Restrict write access to the entire path. Review existing owner memberships. Legacy owners without an active row are deliberately denied.
4. Require updated Android and iOS builds before enabling documents. Older viewers issue anonymous requests and will fail closed. No public compatibility endpoint exists. Verify the bundled API_BASE_URL is the intended HTTPS origin without a path. The server keeps the old /uploads/{name} link format. The viewer uses only the key and ignores the old host. No schema update is required.
5. Keep writes paused during inventory and migration. Run the following from backend/ in the appropriate isolated environment. Store the JSON lines as confidential operational records outside the repository.

~~~sh
python -m scripts.receipt_inventory
python -m scripts.receipt_inventory --mode migrate
python -m scripts.receipt_inventory
~~~

The first command only inspects objects. Each legacy path maps to the SHA-256 of its ASCII basename, including the extension. Content checksums are separate. Investigate missing, ambiguous, invalid, conflicting, unlinked and unreadable objects. Resolve all exceptions against the backup before proceeding. An already_at_target result during inventory means only the private object exists. Check every recorded checksum and count against the manifest. Migration uses exclusive creation, compares both copies and removes the source only after verification. Never run concurrent writers. A partial copy after interruption must be reconciled manually if reported as a conflict.

## Rollback

Keep the authenticated handler and updated client in service. Freeze writes, snapshot both roots, then run the command below only after verifying the legacy root is private. It moves all linked private objects, including new receipts, to their original basename using the same verification. Verify checksums, access controls and the restore again. Never roll back to the static mount.

~~~sh
python -m scripts.receipt_inventory --mode rollback
~~~

## Acceptance on restored synthetic records

- Create two businesses, a read-only accountant, two reps on distinct beats and an owner. Upload synthetic JPEG, PNG, WebP, HEIC and PDF samples to ledger, income and expense parents. Compare bytes and checksums. Check wrong signatures, zero bytes and sizes over 10 MiB. Format checks inspect signatures only. They do not fully decode documents or scan for malware.
- Verify owner and accountant access. A rep can read only a booked entry on an assigned active beat. Check an unassigned beat, revoked membership, wrong business header, expired OTP session, removed parent, unlinked object, invalid key and missing file. No denied response may contain bytes. Test old URLs anonymously before and after migration and rollback. Confirm private, no-store on success.
- On both phones check history and dashboard photos, pending local previews and PDF handoff. Test a redirect to a controlled second host and verify zero requests there. Switch business and log out during transfer. Reopen the viewer, inspect the private cache and confirm no old image or PDF is available. Test a cold restart. Copies deliberately exported to another application are under that application's control.
- Logout clears local credentials. This app uses daily OTP reauthentication and has no refresh-token API or server-side logout blacklist. A separately copied valid bearer remains usable until expiry, daily cutoff or membership revocation. Protect tokens and test revocation independently.
- Measure retrieval latency against representative synthetic volumes. Legacy URL suffix lookups scan three tables. Plan an indexed attachment registry if the pilot outgrows this approach.
- Check the India expiry-day rule, 30-day overdue threshold and local language labels with the distributor. On small screens with enlarged text verify pending payments remain editable offline, retry posts once, and staff cannot open owner dashboards. Confirm full cancellation of ₹700 nets zero, a ₹200 return and ₹100.50 payment leave ₹399.50 on a ₹700 bill, and expired lots are countable but unavailable for sales, van loads and freebies.
