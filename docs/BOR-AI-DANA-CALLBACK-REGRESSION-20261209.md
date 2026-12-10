# DANA callback and cross-mode regression follow-up

Scope: isolated candidate only. ASPI registration and email confirmation reported complete; DANA portal reports Waiting Activation. Do not treat this as ASPI approval.

Current changes: checkout and callback test fixtures now use separate invoices for successful hosted and QRIS cases and load migration 0004; added same-invoice concurrent create regression. Notify reconciliation now reads the exact durable query result back before returning a matched candidate; a missing/mismatched readback remains review_required and never repeats the provider query automatically. Added missing-readback regression. No real provider calls, callback route activation, grants, remote migration or production deployment. Test definitions added, full test execution still required.

DANA Finish Notify service 56 specifies 2005600 Successful and 5005601 Internal Server Error, with an eight-second timeout. Existing public callback remains intentionally disabled. Do not acknowledge an unverified or non-durable notification. The official UAT script's notify webhook is not proof of BOR AI callback. Actual signed provider fixtures, durable processing/recovery, checkout output, UAT and independent review are still open.

Reference: https://dashboard.dana.id/api-docs-v2/api/payment-gateway/finish-notify
