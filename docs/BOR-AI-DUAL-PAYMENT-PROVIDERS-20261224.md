# BOR AI — independent DANA and Midtrans payment tracks

Owner direction (24 Dec 2026): prepare both providers in parallel, then explicitly choose the reviewed provider for **new** purchases. This supersedes the DANA-only preparation scope, not the existing commercial launch gates. No live payments are authorized by this change.

## Switch contract

`BOR_PAYMENT_PROVIDER` is a server-side deployment setting, not a customer-facing choice or an automatic health-based failover. Missing, unknown and case-variant values fail closed.

| Setting | New checkout | Existing orders |
|---|---|---|
| `off` (default) | 503, no provider invoked | Keep original provider's review, notification, refund and metering capabilities running when separately authorized |
| `dana` | Existing DANA checkout and existing independent DANA commercial gates | Continue DANA status and signed callbacks |
| `midtrans` | **HOLD** (503): sandbox restoration and production contract candidate are not commercial settlement readiness | Dedicated Midtrans routes never route to DANA; production notification is a retryable 503 until implemented |

Do not use provider fallback on timeout or ambiguity: a charge may already exist. Existing invoices remain pinned to their original provider and transaction identity. Do not disable callbacks, reconciliation or consumption of existing credits just because the selector changes. Do not change the DANA database or reuse DANA credentials, callback contracts, fee assumptions, or ledger grants for Midtrans.

The shared `/checkout` and `/api/billing/checkout` entry points now use the server selector. DANA return and callback paths remain unchanged. The safe Midtrans return/error pages are `/checkout/midtrans/return` and `/checkout/midtrans/error`; query strings must never confirm payment. Do not register `/api/billing/midtrans/notify` in production yet: it returns 503. No provider is chosen automatically by client input.

## Midtrans sandbox — isolated restoration

Source provenance: closed, unmerged PR #247 exact head `32a9187009bd1b405c81007431c9dbdb438ea669`. Restore its Midtrans-specific implementation, SQL review fixtures and tests only; no historical unrelated code or production migrations. Historical UAT evidence is not current deployed proof. The retired D1 and Worker route are not usable. New migration `sandbox/midtrans/migrations/0001_isolated_sandbox.sql` creates its own sandbox credit tables and identity; the isolated entry point rejects shared D1 bindings, wrong schema identity, missing operator token, non-sandbox credentials and nonseparate signing secrets. Template `tools/midtrans-sandbox/wrangler.example.json` is disabled and uses placeholder D1 ID; provisioning and public routing require separate reviewed execution. It does not change DANA resources.

1. Provision a **new dedicated** D1 only after verifying quota and isolation; never apply this migration to DANA or BOR production. Review the D1 identity and schema readback.
2. Bind the new D1 to the isolated Worker and store sandbox merchant ID, Sandbox Server Key, distinct Signature Secret Key and >=32-character operator token in approved secret storage; never commit or print secrets. Replace the example ID only in the isolated deployment config.
3. Verify owner-only operator checkout/reconcile, logging/privacy, bounded response times and no production access. Enable the isolated Worker only in the sandbox environment. Set Sandbox payment notification URL to the verified deployed `https://<isolated-worker>/webhook`; not the DANA callback. Post-payment redirect is customer-facing only.
4. Run new exact-head Sandbox Snap UAT for payment, pending, expiry, duplicate notifications, status API mismatch, interrupted checkout, full refund, partial refund and chargeback review; record independent dashboard and local ledger evidence.

Current official signature formula: SHA512 of order_id + status_code + gross_amount + Signature Secret Key, **not** Server Key. The Status API uses separate Server Key authentication (https://docs.midtrans.com/docs/https-notification-webhooks and https://docs.midtrans.com/reference/get-transaction-status).

## Production gating and switch-over checklist

- [x] Restore isolated Midtrans sandbox source and tests from prior work; DANA source unchanged.
- [x] Server-side fail-closed selector and provider-specific unverified return paths; test no automatic fallback and no DANA callback disruption.
- [x] Read-only Midtrans commercial contract candidate for locked official Basic/Pro pricing, signed notification and matched paid status. It does not call production Snap, store an order or grant entitlements.
- [x] Restore historical local D1 smoke runner with pinned Wrangler and fresh isolated migration/entry point; CI workflow uses disposable local D1 and synthetic payment replies only.
- [ ] Exact-head CI (including local D1 smoke), isolated Worker provisioning and renewed provider Sandbox UAT; no production DB writes.
- [ ] Midtrans merchant review and selected payment channel approval; separately confirm DANA legal status. Dashboard on 24 Dec 2026 reported Midtrans Business Review in progress and eight channels activation in progress; no readiness claim.
- [ ] Implement production Midtrans-specific durable invoice/attempt journal, trusted status transport, authoritative paid-time evidence, atomic provider-pinned commercial grant/receipt, metering, recovery, refund and dispute paths. Reconcile into one entitlement ledger without double grants or mixing sandbox credits. The existing DANA commercial implementation must not be bypassed or renamed.
- [ ] Merchant-specific fees, digital product rate, tax/FX, margin, legal/privacy and refund policies; no automatic commercial plan/top-up enablement.
- [ ] Review disabled default and rollback, actual deployed version, provider keys and verified notification endpoints. Set the selected provider only after independent financial/security and owner release approval for the exact SHA. If switching from one provider to another, stop new orders on the former provider before switching; retain its existing order processing and ledger. Test readbacks and in-flight invoice handling.

This PR is a preparation checkpoint, not a fully ready dual-production gateway. It deliberately cannot activate Midtrans commercial checkout by flipping the switch alone yet. No production transaction, real payment, remote database creation, merchant configuration save or deployment is implied by local tests.
