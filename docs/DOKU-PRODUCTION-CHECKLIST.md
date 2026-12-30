# Checklist DOKU Production — PR #855 (DO NOT ACTIVATE)

**Status: NO-GO.** This is a release gate document only. No production credentials, routes, bindings, deployment, price change, merge or real payment are authorized by this document. Each unchecked item requires evidence and explicit owner approval for production activation.

## Evidence from isolated staging (2026-12-30)
- [x] Main merged into feature branch only (2955a906); PR remains unmerged.
- [x] Staging D1 backup, restore rehearsal, schema verification and metering deployment completed in run 52747985100 (staging Worker only).
- [x] Verified Basic test account read 1,000 available credits before provider test.
- [ ] Live provider settlement: test chat failed; refreshed balance showed 990 available, 0 used, 10 reserved. Outcome uncertain. Do not blindly retry or release the hold. Reconcile against authoritative provider receipt/status first. No production payment made.
- [ ] Automation 1/5/10: require passing full CI and live isolated account tests for Free, Basic, Pro before release.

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
