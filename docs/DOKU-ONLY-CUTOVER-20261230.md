# DOKU-only migration decision (2026-12-30)

Owner direction supersedes DANA/Midtrans checkout preparation. PR #839 is closed; no merge. DOKU candidate PR #855 is the only new-payment implementation. Legacy schemas, historical receipts, audit evidence and reconciliation data are retained. Do not rename or copy legacy transactions into DOKU.

## Candidate runtime boundary
- DOKU is the default selected provider; unsupported explicit selections fail closed.
- Legacy payment creation and return routes are retired (410); legacy notifications receive retryable 503, not a false acknowledgement. Reconcile outstanding orders separately before production switch.
- Isolated DOKU sandbox checkout, plan, Library and payment history remain gated; disabled if a legacy provider is selected.
- No legacy commercial meter is called; paid metering fails closed until the DOKU tariff and settlement have been approved. No live payment or production switch is performed.

## Release gates
1. Reconcile PR #855 with current main; full CI and DOKU sandbox checkout, webhook, refund and reconciliation.
2. Verify outstanding legacy invoices, refunds, liabilities and active terms read-only; migrate eligible access via audited transition, not fabricated DOKU purchases.
3. Separate Turso staging and Cloudflare D1 production; verify dedicated ledger identity, backup/restore and DOKU environment separation.
4. Complete DOKU credit reservation/settlement and link Automation to verified DOKU subscription reader, never DANA or assumed Basic.
5. Validate DOKU production merchant, callback domains and payment evidence. Keep live activation disabled until gates pass.
