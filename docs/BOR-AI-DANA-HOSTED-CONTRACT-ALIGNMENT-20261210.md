# DANA Hosted Checkout contract alignment — 2026-12-10 WIB

Source: https://dashboard.dana.id/api-docs-v2/api/payment-gateway/create-order-hosted (sandbox validUpTo <= 30 minutes; externalStoreId conditional for QRIS; orderTerminalType required). https://dashboard.dana.id/api-docs-v2/api/qris-acquirer/generate-qris (registered storeId).

Hosted policy validates 30-minute maximum and second-resolution serialized future expiry. When supplied by the trusted server order, validated shop ID is preserved in the durable journal snapshot and sent as externalStoreId. Hosted-only orders may omit it; combined configuration must supply the real provider-registered shop ID. Added WEB orderTerminalType. This does not prove the merchant has a registered shop, nor that every provider-required field is accepted. Existing snapshots with a different signed body must fail closed, not be rewritten or resent. No checkout URL or QR output exposed; verify actual provider response first.

Standalone Node v22.16.0 tests 3/3 PASS; local helper and test Git blob hashes verified before branch update. Integrated contract/journal tests not executed in this session. Merchant UAT and detailed logging proof still pending. No provider requests, deployments, real payments, grants, or paid-service changes.
