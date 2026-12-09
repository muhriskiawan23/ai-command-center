# BOR AI payment and company finance — isolated first increment

Scope: issue #713. Founder requested payment progress, configurable Basic/Pro pricing and automatic company accounting on 2026-12-09. Nothing here enables real payments or changes production. Prior security and release gates remain mandatory.

## Implemented pure projection
- Versioned plan snapshot with explicit credits and maximum provider cost in integer micro-USD; no automatic price increase or implied price approval.
- Locked IDR quote with synthetic FX source, exact rounding, immutable plan snapshot and bounded expiry.
- Synthetic receipt matching: settled status, currency, order, exact amount, payment window and unique merchant reference across orders. **Source marker is a fixture convention, not merchant authentication.** Never expose this input to customers.
- Project receipt into payment clearing / deferred revenue, and cumulative service-period revenue recognition. Duplicate identical records are counted once; conflicting records fail. Journal rows are illustrations of balanced postings, not durable transactions. Recognition snapshots must never be posted repeatedly.
- No database, provider API, network, production routes or entitlement changes.

## Next integration phases (not yet implemented)
1. Admin price catalog: draft version, margin screen (all provider capabilities, fee, FX, tax, other variable costs, full redemption), explicit owner approval, future effective date and immutable published version; RBAC/CSRF, audit log and notice for renewals. Existing valid orders and paid terms remain unchanged. Never silently alter an active customer's price or credits. Only publish new prices after approval.
2. QRIS static: confirm merchant approval and permitted use; create server-side order, show exact IDR amount and expiry, receive customer reference, verify independently in merchant records, then authorize once in a protected admin flow. Wrong/late/ambiguous amounts enter review. Screenshots alone never authorize payment. No auto-debit or automatic merchant verification claimed. Later plug in verified official gateway status/webhook adapter without changing accounting semantics.
3. Durable atomic settlement: authoritative payment event, unique merchant reference, existing billing ledger, entitlement/credit grant and financial journal; if separate stores, use durable idempotent outbox and reconciliation rather than assuming cross-database atomicity. Failed/unknown outcomes remain pending.
4. Persist double-entry ledger with incremental revenue recognition, original IDR and actual accounting FX, fees, taxes, refunds, disputes, settlements, provider costs, owner capital and expenses. Reconcile merchant and provider data; missing data must not silently become zero. Separate USD management reporting from statutory accounting rules and have accounting policies independently reviewed.
5. Owner-only dashboard and automated period reports, export, reconciliation alerts, balance sheet, P&L and cash flow. Link to source events. Validate permissions and close-period corrections.
6. Global budget reserves and per-customer credit controls across seven capabilities; rate-limit handling and independently verified provider costs. Current $1.99/$6.99 list prices and 500/2,000 credit examples are planning inputs, not a new approved live tariff.

## Validation
Run `node --test tests/company-finance-projection-offline.test.js` and full repository tests on an authorized non-deploy runner. Initial isolated JS smoke assertions do not constitute Node test suite or CI success. No paid provider calls or production deployment/migration. Keep URL Reader unchanged; retain P0, independent review and founder release approval.
