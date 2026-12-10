# DANA merchant UAT and release evidence — 9 Dec 2026

DANA only. Owner dashboard screenshot: sandbox credentials issued; payment gateway 0/8 scenarios, QRIS 0/0 (not evidence of passing); UAT not sent; ASPI Devsite incomplete. Cloudflare read-only audit: sandbox Worker exists, D1 binding present, secret list empty. No real credentials were retrieved or stored.

Parallel workstreams:
- Retired gateway runtime removed in #724; retain historical accounting records and isolation identifiers. Complete residual reference scan before release.
- Node 22 local archive #723 regression: 59 passed, not the entire current repository. Exact current readiness worker, two test files, and three SQL migrations matched previous archive blobs before changing readiness. New readiness proof also requires exact unique partial index from 0004, and rejects both missing and nonunique lookalike index. Local Node/SQLite selected tests 7 passed. Native Workerd and full integrated current SHA tests remain open.
- Portal: open Payment Gateway card and record all eight exact scenario names and statuses; investigate QRIS 0/0 with product selection and DANA. Use official scenario runner as a separate provider UAT check, never as proof of BOR AI end-to-end payment. Verify merchant category, registered QRIS store and channel. Provision private key only through isolated trusted secret storage after runtime review. No production key or Client Secret in repo.
- Provider: verify authenticated sandbox create/query/notify, idempotency, amount and currency, expiry and refund; use official sandbox test data. Current public notification route remains disabled; no real payment or entitlement.
- UAT sign-off only after dashboard tests passed and business documents complete. Owner signs actual report. ASPI Devsite: existing account or Create an Account via DANA; complete email verification and retain report. No signing or production application on owner's behalf without authorization.
- Settlement/finance: preserve observation-only inbox, do not promote synthetic provider evidence; require independent authenticated evidence, atomic ledger and term creation, refund/chargeback reconciliation, actual fee and tax terms and review.
- Security/release: G10 HOLD until exact candidate and independent review, real provider sandbox evidence, UAT and ASPI evidence and explicit production approval. No production change or remote migration.

Official references:
https://dashboard.dana.id/api-docs-v2/guide/scenario-testing
https://dashboard.dana.id/api-docs-v2/guide/getting-started/integration-overview
https://dashboard.dana.id/api-docs-v2/guide/payment-gateway/hosted-checkout
