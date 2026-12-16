# Local settlement focused QA — 2026-12-16

Checkpoint: 3c1a3e33ba461db8bff670c354c32dd1de6d8e91. Node.js 22.16.0, node:sqlite, no network or paid calls.

Exact Git blobs restored and verified:
- evaluation/core-local-task-settlement.js: 28a82df7b4475256ecc96421afda30ecc8841b0f
- evaluation/core-task-budget-pricing.js: e8d5c48ec8a084213654b5c1b55eb37eeaff881f
- src/credit-metering.js: 5c6432c9a99f141b86c6dd48b4952851a4fedcd4
- src/provider-text-usage-units.js: 0a88305a7b45b329fd96f775625800d69f542966
- src/provider-usage-receipt.js: ddd191c4f85989fcba7fe982388d253b042f3cac

Executed node --test focused.test.js in isolated local directory. Harness Git blob 32470300ea8c07d9a0f171cee3ac5fd97cd6b8c8; TAP log SHA-256 bc5bd7fdd90531914fd3391e5226a5d6d82f2f5ecc4162ce90069ca917238bab. Harness and raw log remain local, not repository artifacts.

7 tests passed, 0 failed, 0 skipped:
1. Exact accepted receipt settles 3 synthetic micro-USD and duplicate denied.
2. Wrong response identity or altered token bounds retains hold.
3. Missing acceptance prevents verifier invocation.
4. Receipt replacement during verification prevents debit.
5. Invalid stored budget bounds prevents verifier invocation.
6. Settlement insert failure rolls back simulated pool debit and replay guard.
7. Dispatch deletion during verification is detected.

Limitations: simplified SQLite schema and test doubles for task journal, context usage reader, provider budget pool and verification. This is NOT the three newly added full-repository settlement regressions, real pool integration, actual commercial credit debit, provider billing proof, or native D1. Earlier transport/session/dispatch original tests were separately rerun (17+8=25 passed). Do not treat overlapping checks as new unique release tests.

Remaining boundary: legacy no-dispatch fixture path remains permitted; missing intent before the first read cannot be treated as a production proof of non-dispatch. Production needs a durable mandatory intent and exact acceptance, verified all-in tariff, atomic existing commercial-ledger integration, and full/native regression. Keep managed sessions inactive. GitHub checkout DNS unavailable; wrangler/workerd not found locally. No CI dispatch, production changes, schema migration, merge or deployment. Release HOLD.
