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
6. sql/doku-revocation-candidate.sql
7. sql/doku-refund-promotion-candidate.sql

Keep the sandbox payment ledger separate; sql/doku-sandbox-ledger.sql belongs in a sandbox-only database.

## Release blockers
Router gates are hard-disabled. Before enabling staging, implement trusted quota provisioning, request admission/rate limiting, owner session fencing, retained-lock recovery, and verified DOKU status normalization. No live payment or credit grant may be enabled on the basis of this runbook.

Verify real R2 conditional writes, D1 atomic admission, cross-account isolation, downgrade, upload/delete/retry, browser attachment selection, and generated image persistence. Verify DOKU sandbox signature and independent status reconciliation with actual provider responses. Production also requires refund/reversal handling, reconciliation and operator approval.

Do not copy merchant secrets into GitHub, logs, or chat. Rotate previously exposed keys in the merchant dashboard. No resource creation or migration is performed by this document.

## Sandbox billing routes (isolated staging only)
Routes: POST /api/billing/doku/checkout ({"sku":"basic"|"pro"}), POST /api/billing/doku/webhook, POST /api/billing/doku/reconcile ({"invoiceId":"..."}). A cron (*/10) reconciles pending, recently expired and paid orders.

Secrets (set with wrangler secret put, never in chat or Git): DOKU_SANDBOX_CLIENT_ID, DOKU_SANDBOX_SECRET_KEY, plus the session secrets of the dedicated staging auth database.

Flags default to off: BOR_DOKU_STORAGE_ATTESTED, BOR_DOKU_CHECKOUT, BOR_DOKU_SANDBOX_ACTIVATION. The last one writes sandbox purchases into the staging entitlement tables (provider_reference prefixed "sandbox:"). This is an exception to the separate-ledger rule above and is only for a database that will never serve production.

The config keeps workers_dev false. Add a dedicated staging route and set the DOKU sandbox Notification URL to https://<staging-host>/api/billing/doku/webhook.

Test Basic and Pro with two different synthetic accounts: terms cannot overlap.

Refunds: a REFUNDED status from DOKU revokes automatically. Virtual Account refunds handled outside DOKU may never report it; an operator then inserts one doku_revocation row (reason 'refund') for the invoice. A manual revocation must also set the matching doku_sandbox_orders row to 'refunded', otherwise repurchase stays blocked.

Orders in status 'review' were paid but not activated. Find them with `SELECT invoice_id,account_id,sku,created_at_ms FROM doku_sandbox_orders WHERE status='review'`, refund them in the DOKU dashboard, then set the row to 'refunded' if reconciliation does not. There is deliberately no HTTP route that grants or revokes by hand.

The staging commercial database is sandbox-only for its whole life. Activation and checkout stop if it holds any purchase whose provider_reference does not start with "sandbox:". Production needs a new database.

## Subscription lifecycle policy (approved 2026-12-26)
- Free -> Basic: activate immediately after independently verified DOKU sandbox payment; 1,000 package credits and 2 GB Library for 30 days.
- Free -> Pro: activate immediately after independently verified payment; 2,500 package credits and 5 GB Library for 30 days.
- Basic -> Pro: charge the full Pro price Rp220.508; activate Pro immediately for a new 30-day term and replace the Basic package balance with 2,500 credits. The unused Basic package balance expires; no proration.
- Pro -> Basic: charge Basic Rp91.771 now, but start its 30-day term and 1,000 credits at the current Pro expiry.
- Basic -> Basic and Pro -> Pro: early renewal is charged at the full plan price; the new 30-day term and full package credits start at the current expiry.
- Basic/Pro -> Free or cancellation: schedule Free at the current expiry. The current paid term remains usable through expiry.
- Failed or unconfirmed payments do not change plan, term, credits, or quota. Duplicate webhook delivery must not duplicate grants.
- Package credits reset at each paid term and never accumulate. Purchased top-up credits are not implemented; do not display or grant them.
- Downgrade reduces the Library quota at the effective time, but existing files are retained. Uploads that exceed the new quota are refused; downloads and deletion remain available.
- Auto-renewal is not enabled. Renewal is manual until the payment method and provider agreement support recurring charges.
- A verified refund/reversal revokes the affected paid term and synchronizes quota. Unresolved or mismatched provider status remains in review and grants nothing.

The only implemented checkout in this candidate is DOKU sandbox on an isolated staging Worker. It is not production billing, and the staging activation flag must remain disabled until the recovery, binding, privacy, quota, and provider evidence gates below are satisfied.

## One-command staging deploy
Run `bash scripts/deploy-doku-staging.sh` from a machine where wrangler is logged in. It asks for DOKU sandbox secrets through wrangler's hidden prompt.

## Shared staging database (Free plan)
Set BOR_STAGING_SHARED_AUTH_D1=true, BOR_STAGING_AUTH_D1_NAME=bor-ai-commercial-billing-staging and BOR_STAGING_AUTH_D1_ID=802872fb-25a6-4275-a9c7-08c1a2a744e2. Login tables then share that staging database. Production must use separate databases.
