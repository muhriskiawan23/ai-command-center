# Offline atomic DANA settlement candidate — 2026-12-10

Portal Payment Gateway UAT 15/15 and owner sign-off completed; ASPI testing in progress. This does not certify BOR AI's callback, accounting or QRIS.

This evaluation-only SQL joins the existing sandbox invoice, bound attempt, matched paid query and refund claim within one SQLite writer transaction. An immutable candidate row projects a simulated 30-day term and receipt, never a spendable balance. Exact replay is a no-op; conflicting writes, overlapping terms, cancelled evidence and any prior refund claim are blocked. A subsequent refund claim holds the retained projection. No routes, bindings, production migration, provider calls or active credit ledger changes.

Run: `node --test tests/dana-offline-atomic-settlement.test.mjs` on Node >=22 with node:sqlite.

Limitations: input journal rows are synthetic or sandbox evidence only, not independent authentication. Production architecture still requires authoritative immutable commercial quote (including USD cost/margin, owner, period and currency), atomic real receipt/term/ledger and close-period policy, trusted server authentication, production refund/outbox and spend fencing, exact hosted D1 concurrency and crash tests, and owner approval. No provider ACK should depend on this offline view. The prior cross-database inbox remains review-only. Do not apply this SQL to any remote D1 or wire it to active entitlement.
