# DANA review ledger — Cloudflare D1 REST evidence, 2026-12-11

Candidate: 3bb0feb71fba371cc2d2c02e7af9a307c2c51bf6.
Target: existing bor-ai-billing-staging D1. No new database, no production database writes.
Scope: synthetic records only, prefix SYNTH-DANA-20261211-R1. Fixture history remains in review tables; must not be promoted to commercial data.

## Applied schema
- evaluation/dana-production-review-inbox.sql (bbbeacff1e2347539a6d9a2ced12219d7111a5b4)
- evaluation/dana-production-settlement.sql (93940f90e47bc679890927aedcbc11f456c0d581)
- evaluation/dana-production-invoice.sql (59e91ae78f3530111f2374b72e066bc506420423)
- evaluation/dana-review-commercial-ledger.sql (abb2af189efe3837169e1443ca766b788b778521)
- evaluation/dana-pilot-reservation.sql (fb0aee35c451eeb678afc9bb0489347930456d9a)

Readback: 9 new tables, 26 triggers, 1 ledger view. Existing tables were not modified.

## Native D1 REST results: 12/12
1. Settlement plus grant.
2. Duplicate settlement rejected.
3. Usage debit.
4. Duplicate debit rejected.
5. Overspend rejected.
6. Other-owner debit rejected.
7. Future credits unavailable.
8. Expired credits unavailable.
9. Refund hold blocks debit.
10. Settlement rolls back when grant clock is invalid (readback zero settlement and grant).
11. Duplicate pilot reservation rejected.
12. Pilot amount over cap rejected.

Local Node 22.16.0: 69/69 tests passed, zero failed or skipped. This is not full-repository regression.

## Limits and release posture
D1 REST SQL tests are not Worker-native binding or deployed HTTP E2E tests. No live provider calls, provider ACK, real payment, production deployment or commercial entitlement. No credentials embedded in evidence. Merchant public key file SHA-256 SPKI verified locally: be8a98f962c14f3055b814aa1bd805880b1f5d7d928430cca4c093132c656ca6, RSA 2048; this is not confirmation of the private key pair or DANA provider public key.
Production secret storage attempt remains unverified. DANA provider key and hosted pilot configuration still required. Keep live checkout disabled.
