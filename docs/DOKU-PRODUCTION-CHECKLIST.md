# Checklist DOKU Production — PR #855

**Status: NO-GO for public checkout pending implementation and release gates.** Owner approved continuing toward DOKU Production activation on 2026-12-30; this document does not authorize a real test payment or price changes. Do not enable public checkout before the production-specific runtime and release gates are verified.

## Evidence from isolated staging (2026-12-30)
- [x] Main merged into feature branch only (2955a906); PR remains unmerged.
- [x] Staging D1 backup, restore rehearsal, schema verification and metering deployment completed in run 52747985100 (staging Worker only).
- [x] Verified Basic test account read 1,000 available credits before provider test.
- [x] Staging live provider settlement verified on 2026-12-30: exact provider model alias fix `f7a8de3d551ae3bb7bc7af4bb22ede16917726e9`, deployment run 52764532287. Three measured debit rows (1 + 2 + 2 credits), Basic available balance 979 → 974; two pre-existing pending reservations totaling 21 (including the original 10) remain untouched. Outstanding holds are separate from confirmed usage. No production payment made.
- [ ] Automation 1/5/10: require passing full CI and live isolated account tests for Free, Basic, Pro before release.

## Production merchant and infrastructure evidence (2026-12-30)
- [x] Signed-in DOKU Production dashboard for BOR AI reports account verified; BRI VA Non-SNAP and SNAP both display Active. Existing checkout uses BRI VA and Non-SNAP signing.
- [ ] BRI VA Non-SNAP Payment Notification URL is empty. Set it only to the reviewed, deployed production webhook after the dedicated runtime is ready; never point to staging.
- [x] Provisioned empty D1 `bor-ai-commercial-billing-production` (`d5834173-1608-402e-ba89-9f09c316e0f9`), separate from staging and the production chat DB. Cloudflare free database quota increased from 9/10 to 10/10. No paid upgrade; database contains zero tables and is not bound to a Worker. No production migration or deployment performed.
- [ ] API credentials for the verified live merchant must be configured as protected production secrets without copying into chat, code, or logs; official live checkout endpoint: `https://api.doku.com/checkout/v1/payment`.
- [ ] Current code is sandbox-only: `src/doku-sandbox-client.js` uses sandbox host and allowed origins; `src/doku-staging-runtime.js`, billing, metering and account routes enforce isolated-staging. Implement and independently review a production-only path before public activation; do not set staging flags on the production Worker.

## Release gates (all unchecked until independently verified)
- [ ] Confirm owner approves exact commit, production release window, rollback and operator roles. Keep PR draft/unmerged until approval.
- [ ] Confirm official DOKU merchant onboarding, live credentials and channels; store secrets in protected production environment, never in code/logs/chat. Verify separate sandbox vs production endpoints and signed configuration. Never reuse staging ledger, database or bucket.
- [ ] Implement/review production-specific payment runtime and authorization boundary; verify current code's isolated-staging checks cannot be bypassed or accidentally activated. Production DOKU webhook, status inquiry, checkout and credential rotation require separately reviewed release; never flip sandbox flags to enable production.
- [ ] Verify official plan catalog unchanged: Free/Basic/Pro prices, currency, credit allocations, durations, storage and manual renewal; compare checkout invoice amount against catalog. No price changes.
- [ ] Inventory production D1/R2/resources and migration dependencies; encrypted DB backup, restore into isolated target, verify counts and schema integrity. Verify private R2 access and account-scoped library entitlements. Stop on unexpected differences.
- [ ] Verify webhook signature, exact merchant/invoice ID, amount/currency, verified status inquiry, idempotency, replay/duplicate rejection, cancellation/expiry and delayed/out-of-order events. No activation from front-end redirect or unverified receipt.
- [ ] Rehearse create/return/reconcile, upgrade, renewal, cancellation, expiry, reversal/refund handling and audit trails; preserve legacy DANA historical reconciliation, do not reactivate legacy checkout.
- [ ] Demonstrate real provider-backed credit reservation and atomic measured debit (actual usage, provider-issued request ID/model), no double debit; insufficient balance, expired/revoked term, provider errors/timeouts and reconciliation-required paths must fail closed. Verify dashboard matches ledger. Reconcile the existing unresolved staging reservation before go-live.
- [ ] Validate all customer automation admission paths, schedule confirm/edit/resume, cron/retry, daily run quotas, concurrent requests, downgrade/expiry, per-account isolation and provider dispatch: registered Free 1, Basic 5, Pro 10. Guest and unverified identities get no entitlement. Check server-owned plan resolution at dispatch; pilot review runtimes stay isolated.
- [ ] Verify provider and request cost caps, logs/alerts for failed or stuck payments/credit holds, redacted diagnostics, operator reconciliation playbook, and emergency stop. No sensitive data in public logs.
- [ ] Verify candidate CI, regression/security checks, staging E2E evidence and rollback rehearsal. Record release commit, backup evidence, migration output, and sign-off.
- [ ] Owner grants explicit production go-live permission. Only then schedule bounded live validation under an separately authorized payment amount; verify settlement, credits and automation entitlement, with rollback on any discrepancy.

## Rollback / no-go
Disable new checkout and metered dispatch via reviewed production release controls; stop further provider attempts when outcome is uncertain. Preserve ledgers, receipts and reservations for reconciliation; do not drop tables, erase charges, or restore over live writes without an incident-approved recovery plan. Existing production remains unchanged.
