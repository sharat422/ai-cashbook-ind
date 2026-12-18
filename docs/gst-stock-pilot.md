# GST invoice stock pilot

The server switch GST_STOCK_ENABLED defaults to false. Keep it off until the distributor and accountant approve the samples, corrections, returns and stock records. This is a server-wide switch. Use an isolated pilot instance. Keep the existing invoicing system as the sole issuer until cutover. Never enter a sale twice.

## Contract

Use Customer → Add Credit → GST invoice. POST /api/v1/customers/{customer_id}/ledger with the existing credit form, a stable client_id, and the GST fields. Each catalogue line uses item_id, quantity and uqc. Multiple lines use the lines JSON array in invoice order. The optional top-level item_id must match the first line. The line amount is the agreed total for that line, including tax only when price_includes_gst is true. The existing GST engine computes tax and rounding per line. Ordinary item bills stay separate and excluded from GST exports.

With the switch on, a tracked product requires a positive quantity with at most three decimal places, a UQC matching the catalogue base unit, and an invoice-wide location of godown or van. The app sends godown for the owner and the signed-in rep's van for staff. An authorized owner can specify van_user_id through the API. Staff cannot draw from someone else's van or the godown. The stock engine enforces month locks and current expiry eligibility, including on replay. No manual batch selection or alternate unit conversion is offered in this flow.

Free goods, separate invoice discount fields and applicable active trade schemes are unsupported. Do not encode free items as zero-price lines or issue a second bill. Untracked products, services and manual HSN-only lines have no inventory effect. A manual line cannot be matched by name to a tracked product. Use the catalogue picker for every tracked line.

The server stores one gst_stock_lines record per tracked position. Each links the ledger invoice to a stock move group named gst: plus the stock-line ID. A draft records the source without reserving goods. Issue rechecks eligibility and posts the sale, number, ledger and optional cash receipt together. Retry with the same customer and client_id. Preserve the original key and source in the offline queue. A rejected replay remains unconfirmed. Check old queued entries and drafts before enabling. Older clients without a location cannot post tracked items when enabled. Historical invoices and unlinked drafts are never inferred from names or backfilled.

For physical goods use POST /api/v1/gst/credit-notes with reason return, the original invoiceId, taxable amount, actual quantity, stable clientId and date. Supply the one-based line for a multi-item invoice. Returned units go back to the source and batches recorded at sale. A discount or other value-only correction has no stock movement. Cancel through the invoice action before any credit notes. Cancellation reverses stock and excludes the linked cash receipt. Generic stock reversal is blocked for these movements.

## Migration and rollback

1. Pause writes and reconcile pending drafts. Back up the database and verify recovery in isolation. Install the updated app before enabling posting.
2. In backend/ against the intended database, run python -m scripts.gst_stock_schema up. Startup also creates the additive table. No historical stock or tax document is rewritten.
3. For synthetic rehearsal only, set GST_STOCK_ENABLED=true on the isolated server and restart. Verify the flows below before seeking approval to enable it elsewhere.
4. To pause, freeze new invoicing, set GST_STOCK_ENABLED=false and restart. New sales then follow the legacy non-integrated flow. Stock-linked drafts cannot issue while paused. Keep the updated server and records for corrections of already-posted invoices. Avoid switching modes with outstanding offline work.
5. With services stopped, python -m scripts.gst_stock_schema down removes an empty table only. It refuses to destroy live links. Retain a populated table or recover a coordinated pre-cutover snapshot and reconcile subsequent activity. Never drop links while retaining their stock moves.

## Manual acceptance with synthetic data

- Start with 100 PCS. Issue 10, verify 90. Simulate a response timeout, replay and verify 90, one invoice number, one ledger credit and one stock movement. Return two and verify 92. Apply a value correction and verify 92. Repeat for the rep's own van and check another van is denied.
- Use a second paid-at-sale invoice. Confirm one matching cash payment, zero new debt, and no duplicate collection. Cancel it and verify its goods return once. Review the number series and cancellation status.
- Save a draft and sell the last stock elsewhere. Confirm issue is refused without consuming a number. Check two simultaneous sales, expired lots, wrong UQC, free items, active schemes and an offline retry after expiry.
- Compare printed GST invoice and credit-note amounts with the ledger, GSTR-1, GSTR-3B summary and Tally files. Multi-rate exports can show one row per rate or line. Reconcile by invoice reference and totals. Confirm an ordinary item bill never appears in GST exports.
- Review with the accountant before live use. No tax filing, external invoicing service, store submission or production migration is part of this change.
