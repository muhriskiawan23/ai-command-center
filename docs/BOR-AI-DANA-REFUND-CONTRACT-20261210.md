# DANA full refund offline contract — 10 Dec 2026

Hosted and QRIS acquirer Refund Order service 58 use distinct documented paths. This initial non-aggregator contract accepts only full refunds of a matched paid sandbox candidate from a trusted server workflow. It binds original partner and provider reference, original external ID, merchant/client, currency, exact amount and unique-intent reference shape, QRIS shop and 25-character partner reference. Response screening checks HTTP/code, identity, amount and timestamp; pending, inconsistent and unexpected responses require reconciliation. No partial or capture refunds supported. No automatic retries. Response candidate is NOT authenticated or authoritative and never posts finance entries, freezes credits or dispatches funds.

Node v22.16.0: node --test tests/dana-refund-contracts.test.mjs — 7/7 pass, 0 failed. Exact tested Git blobs 1dc7b7027321fad55a227a131a78424d693dbdbe and e660481294d1f4d5c02cdcb017235763ba5a820b. No real provider requests, new secret access, deployment or paid usage. Durable refund claim, provider transport, actual payment evidence, reconciliation, release and partial refund policy remain open. Existing UAT Worker update blocked in prior attempt; do not circumvent the tool denial or arm provider requests.

Official contracts:
https://dashboard.dana.id/api-docs-v2/api/payment-gateway/optional-api/refund-order
https://dashboard.dana.id/api-docs-v2/api/qris-acquirer/optional-api/refund-order
