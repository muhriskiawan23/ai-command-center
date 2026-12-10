# DANA finalization: exact runner scenario validation (2026-12-10)

Parent candidate 90a7f3b9f4876821be0328f30332aab4feb8934b. Scope: QA runner only; no product feature or production configuration changes. Five executable/test files from the previous dispute-report change matched their Git blob hashes in the reconstructed local tree. Re-ran the 132 focused Node 22.16.0 tests including atomic settlement in the same local directory: 132 passed, 0 failed, 0 skipped. This is NOT a complete checkout or full-repository regression. The available full ZIP e899df28 is a different history (GitHub comparison: 53 ahead, 944 behind); do not present it as this candidate.

Runner now covers 17 SQL files including dispute schema, and an explicit --sqlite-scenario-only mode executes the same scenario with serial replay. No-argument mode still requires genuine Miniflare local D1 and runs concurrent replay. No automatic fallback. Locally executed:
- node --check scripts/dana-native-settlement-qa.mjs — PASS.
- node scripts/dana-native-settlement-qa.mjs --sqlite-scenario-only — exit 0; SQL split preflight PASS: 17 files; SQLite scenario PASS (serial replay; native D1 NOT RUN). Margin, rollback, replay, batch payout, refund freeze, dispute report, balanced proposal.
- node scripts/dana-native-settlement-qa.mjs — exit 1; 17-file preflight PASS, ERR_MODULE_NOT_FOUND for miniflare. Registry npmjs lookup EAI_AGAIN. Native D1 NOT validated.
- node --test tests/company-dana-*.test.mjs tests/company-reversal-schema-fence.test.js tests/company-reversal-correction-offline.test.js tests/dana-offline-atomic-settlement.test.mjs — 132/132 PASS.
Runner tested Git blob 9191bb6279859e74a961e622344d83e4a03c79f4. Parent commit GitHub workflow/status queries returned no runs or status entries. No CI success asserted.

Remaining release gates: exact full checkout regression; native Workerd/D1; hosted private QA; real merchant tariff/settlement and bank reconciliation; authenticated callback and ASPI/QRIS evidence; independent security and billing review; G10 approval. Synthetic dispute reporting does not establish actual dispute resolution or commercial entitlement. Do not merge or activate. No remote migrations, deployment, paid provider calls or real payments performed.
