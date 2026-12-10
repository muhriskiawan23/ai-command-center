# DANA sandbox onboarding — Payment Gateway + QRIS
Owner selected Payment Gateway and QRIS. Midtrans remains an independent pending provider. DANA merchant legal verification is pending. This candidate is not an operational payment integration.

## Portal URL contract (planned; not published)
- Finish Payment URL: https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/v1.0/debit/notify
- Finish Redirect URL (binding callback): https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/v1.0/auth/redirect
- Checkout PAY_RETURN (separate create-order field): https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/checkout/return
- Health: https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/health

DANA hosted checkout and QRIS both use the ASPI Finish Notify path. Binding redirect is distinct and deliberately disabled. The notify route deliberately returns 503, never an acknowledged settlement. Redirect returns 403; PAY_RETURN is non-authoritative. Do not claim UAT readiness or use these endpoints for real money. Portal validation of the URLs is not verified.

## Isolation
Standalone Worker config, no routes to production, no database, KV, storage, service binding, secrets, outbound API or billing mutation. No automatic previews. No deployment workflow. Owner approval and quota verification required before publishing this isolated Worker. Avoid logging callback query strings or raw bodies at all layers, including platform logging; verify deployment configuration. No provider secrets in source or chat.

## Next gates (not implemented)
- Independently review DANA public-key signature verification, timestamp/replay policy, strict bounded JSON and exact merchant/partner identity checks.
- Separate order creation and QRIS generation adapters; verify authoritative Query Payment/QRIS status against stored immutable order and exact IDR amount, merchant, provider reference and state. Never infer payment from redirect.
- Atomic idempotent ledger/entitlement with provider namespace, callback replay/race, expiry, refund and recovery tests, isolated sandbox storage.
- DANA sandbox UAT and ASPI checklist, legal approval, independent security review and explicit production authorization. No paid API or real payment without authorization.

Official references:
https://dashboard.dana.id/api-docs-v2/guide/payment-gateway/hosted-checkout
https://dashboard.dana.id/api-docs-v2/api/payment-gateway/finish-notify
https://dashboard.dana.id/api-docs-v2/api/qris-acquirer/finish-notify
https://dashboard.dana.id/api-docs-v2/guide/dana-widget/widget-binding
