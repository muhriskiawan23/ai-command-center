# DANA SNAP offline signature proof
Separate offline candidate based on PR #636. No change to deployed Worker; notify still returns 503 and binding redirect 403. No provider network, real keys, orders, or ledger writes. All keypairs generated at test runtime.

References: DANA asymmetric SNAP authentication and both Finish Notify contracts:
- https://dashboard.dana.id/api-docs-v2/guide/authentication/authentication-asymmetric
- https://dashboard.dana.id/api-docs-v2/api/payment-gateway/finish-notify
- https://dashboard.dana.id/api-docs-v2/api/qris-acquirer/finish-notify

RSA-2048 PKCS#1 v1.5 SHA-256, SPKI provider public key, PKCS#8 merchant private key. The dashboard merchant keypair is not automatically the provider verification key; obtain the DANA sandbox signing public key independently from official DANA guidance. Do not reuse production or merchant public key to authenticate DANA. Strict JSON subset intentionally fails closed on noncanonical lexemes or duplicates; compatibility requires signed provider fixtures and SDK cross-check. Path allowlist is provisional pending exact outbound contract review. Five-minute clock window and 64 KiB request cap are local safety policy, not asserted DANA requirements. Header identity checks do not cryptographically bind unsigned headers. No persistent replay claim yet. Authenticated notification is not evidence of entitlement; require authoritative order query, exact merchant/order/reference/currency/amount and atomic ledger/replay protection before acknowledgment. Cancellation is not settlement. No activation or release authorization.
