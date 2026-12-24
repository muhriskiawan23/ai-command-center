# Midtrans onboarding and backup recovery — 2026-12-24

Status: **HOLD**. Technical work is progressing; no claim that merchant review is the sole remaining blocker. Last authenticated dashboard inspection on 24 Dec: account/business registration Done, Business Review In progress; eight payment channels activation in progress; production Finish Redirect URL saved as `https://app.getborai.com/`.

## Backup

The 10 Dec historical evidence `docs/BOR-AI-DANA-SANDBOX-V2-HOSTED-EVIDENCE-20261210.md` records a verified local restore (6 business tables, 2 indexes, 9 triggers, 20 rows, no production orders). SQL SHA256 `0ed2b940eba51fe5ff71ece93ad4a7ef178258f987155da7b1fa61576c30e75e`. File was delivered to owner, not committed. Owner reports they may have lost it. A fresh isolated database using the recovered source/migration and new sandbox UAT is acceptable for technical validation. Do not manufacture the old data or assert a backup restore. The retired worker's previous route was disabled and D1 removed, but its resource/old secrets were not deleted at that point. Current resource and credential availability must be verified, not assumed. Prior account inventory showed 10 D1 databases; confirm quota before provisioning; do not delete DANA or any other database to make space.

## Dashboard checklist (Production)

- Business name/entity, owner, tax ID, business website and email/finance PIC: populated in last inspection. Verify accuracy against registered records; never invent legal details.
- Customer Service and Business Address: blank at last inspection; require the official public support number and registered business address from owner or authoritative business records.
- General business logo not present in last inspection; Snap branding already had BOR AI logo. Verify the original logo asset before uploading elsewhere.
- Finish Redirect URL: saved application homepage. Once distinct Midtrans return pages are deployed and verified over HTTPS, set finish/success to `https://app.getborai.com/checkout/midtrans/return` and error to `https://app.getborai.com/checkout/midtrans/error`. These pages never authorize payment by URL/query.
- Snap Checkout System success/error: previously `http://example.com`; replacement prepared but not saved (production configuration change required confirmation). Must be updated after verified return deployment.
- Payment Notification URL: leave unregistered until signed notification, authoritative status verification, durable settlement and reconciliation are operational. Proposed endpoint `https://app.getborai.com/api/billing/midtrans/notify` currently intentionally returns 503; not ready to register as operational callback.
- Recurring notification and account-linking callback are only for actively implemented Subscription API / GoPay tokenization. BOR AI is preparing a manually purchased recurring term, not automatic debits; do not configure unused callbacks.
- BI SNAP notification is a separate integration requiring merchant public key / credentials; not equivalent to Snap Checkout. Leave it unconfigured unless deliberately implementing that product.
- Google Analytics code, custom fields and extra payment channels are optional; avoid fabricated tracking IDs, registrations or data collection. Confirm email notifications, bank payout details, required documents and merchant status in live dashboard; never create or change bank destination without owner authorization.
- Access Keys: verify Sandbox vs Production. Configure distinct read-only status and least-privilege checkout server keys and separate Signature Secret Key in secure server storage. Never echo keys in chat or commit them. Current key scopes and expiry are not verified.

## Exact technical gates

- [x] Restored prior sandbox code/tests and native D1 smoke workflow from #247; new exact-head smoke succeeded after migration isolation and action pin fixes.
- [x] Provider selection `off|dana|midtrans` for new checkouts; no automatic fallback; DANA callback/returns preserved.
- [x] Isolated production-contract review transport with separate key roles, pinned endpoints, redirect allowlist, status scope and 8s bounded response.
- [x] Isolated review order journal: immutable owner/request and dispatch, one Snap issue even on response loss, independent status + signed notice, explicit settlement time, atomic evidence/candidate receipt, replay uniqueness, reversal hold. This is evidence only, not commercial credit delivery.
- [ ] Real Midtrans sandbox redeployment on its own D1 and fresh provider UAT (prior successful testing not equivalent to current deployment). Do not reuse DANA resources.
- [ ] Wire and review actual commercial Midtrans transport/journal into canonical entitlement, usage-metering/refund ledger and provider-pinned account/transaction reads; approved fee/tax/margin schedule, refund/reversal reconciliation and pause/drain behavior. Current review receipt does not grant real customer credits.
- [ ] Verified public callback/return deployment + dashboard settings readback; sandbox and production credential scopes/expiry; legal / payout / channels verification.
- [ ] Full production release approval only after exact-head CI, hosted UAT, rollback/economics/privacy/security review, and merchant approval. Only then can `BOR_PAYMENT_PROVIDER=midtrans` serve paid checkout.

Sources: Midtrans Payment Settings, Snap Backend Integration, Status API, and Access Keys docs: https://docs.midtrans.com/docs/payment-settings , https://docs.midtrans.com/reference/backend-integration , https://docs.midtrans.com/reference/get-transaction-status , https://docs.midtrans.com/docs/access-keys .
