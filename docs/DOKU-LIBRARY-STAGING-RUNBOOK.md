# DOKU and Library staging runbook

Status: candidate only. Do not deploy or migrate the production bor-ai-chat database.

## Operator provisioning
Create a separate D1 database and private R2 bucket in the authorized Cloudflare account, for example bor-ai-commercial-staging and bor-ai-library-staging. Bind them to a separate staging Worker as BOR_COMMERCIAL_DB and BOR_LIBRARY_BUCKET. These names are proposed, not existing resources. Do not expose R2 public access. Use a staging Google OAuth configuration and synthetic accounts.

Apply candidate SQL to the isolated database in this order:
1. sql/doku-commercial-candidate.sql
2. sql/doku-credit-reservation-candidate.sql
3. sql/doku-library-candidate.sql
4. sql/doku-library-lock-candidate.sql
5. sql/doku-library-entitlement-fence-candidate.sql

Keep the sandbox payment ledger separate; sql/doku-sandbox-ledger.sql belongs in a sandbox-only database.

## Release blockers
Router gates are hard-disabled. Before enabling staging, implement trusted quota provisioning, request admission/rate limiting, owner session fencing, retained-lock recovery, and verified DOKU status normalization. No live payment or credit grant may be enabled on the basis of this runbook.

Verify real R2 conditional writes, D1 atomic admission, cross-account isolation, downgrade, upload/delete/retry, browser attachment selection, and generated image persistence. Verify DOKU sandbox signature and independent status reconciliation with actual provider responses. Production also requires refund/reversal handling, reconciliation and operator approval.

Do not copy merchant secrets into GitHub, logs, or chat. Rotate previously exposed keys in the merchant dashboard. No resource creation or migration is performed by this document.
