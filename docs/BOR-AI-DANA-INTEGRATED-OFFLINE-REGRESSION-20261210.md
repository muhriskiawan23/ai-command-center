# Integrated offline DANA regression — 10 December 2026

Base candidate 70e5a0aaecf8dab7bd28270df78a4d85e2d04e57. Node 22.16.0, in-memory native SQLite with a D1-compatible facade, generated independent RSA keys, mock HTTP only. All ten imported source files and four migration files matched exact Git blobs from this candidate. Eight newly added integration tests: 8 passed, 0 failed. Combined selected regression across seven test files: 33 passed, 0 failed, 0 skipped. Test blob ed8249cce1c95d27df9eaa322399f58ca5ee466c.

Coverage: official Basic/Pro catalog, Hosted Checkout and QRIS request signing, durable single-dispatch invoice claim, bound provider reference, callback signature and timestamp validation, one query claim, trusted-transport response screening, stored observation readback. Concurrent cross-mode attempts, 20 concurrent duplicate callbacks, network failure on create/query, mismatched amount and time, cancellation and refund evidence held without grants. The test called no real provider. The query failure is a simulated network exception, not an elapsed timeout test. Observation remains nonauthorizing, not actual payment settlement or package activation.

Reproduce: node --test tests/dana-integrated-offline.test.mjs tests/dana-create-order-uat.test.mjs tests/dana-hosted-order-policy.test.mjs tests/dana-notify-time.test.mjs tests/dana-query-claim-proof.test.mjs sandbox/dana/uat/test.mjs sandbox/dana/uat/evidence.test.mjs

This is a selected regression, not full-repository CI, native hosted Workerd, provider UAT, production release, or independent review. No secrets, production migration, deployment, payment, or paid API use. Logging hardening remains unresolved and no provider test was authorized or executed.
