# Exact-source Managed Agent local QA — 2026-12-16

Tested checkpoint: 303214162da5d8e7c7d7109b50bbbcc11b183035
Runtime: Node.js 22.16.0, local SQLite via node:sqlite. Source restored through GitHub file reads; no complete checkout available. All eight local Git blob hashes matched the checkpoint before execution.

| File | Git blob SHA |
|---|---|
| src/core/openai-managed-agent.js | c71a20f462fd80e4a63f9ca68988580920575c47 |
| evaluation/core-managed-agent-session-read.js | 3be3464e15a23a77d0a68c530e08052e479e1529 |
| evaluation/core-managed-agent-root-turn.js | 2a829f8e11483cbe3fdac182b6391e8649d54ce4 |
| evaluation/core-agent-external-claims.sql | 456b6863ffee4b8e355b9ad079d8da36eed3336f |
| evaluation/core-managed-agent-session-bindings.sql | f5748b832140d2d9248b3ad088ed911c85b6c382 |
| evaluation/core-managed-agent-root-turns.sql | a4e242d0b07cce01c6852d739e57b3c2b6e11701 |
| tests/openai-managed-agent.test.js | 0ae5fc73d621f719618f9036e882c9845d25b7f4 |
| tests/core-managed-agent-session-read.test.js | d51640ce15cdde3ffefafeb53f51ddf2c47767f9 |

Command from recovered isolated directory (ES module package type):
`node --experimental-sqlite --test tests/openai-managed-agent.test.js tests/core-managed-agent-session-read.test.js`

Actual combined run summary: tests 17, pass 17, fail 0, cancelled 0, skipped 0, todo 0. Transport 8 tests; session/root binding 9 tests. Provider requests are mocked by the repository tests. Session/task journal support tables are synthetic fixtures from the original tests; SQLite is not native D1. No paid requests.

This evidence is limited to these two unchanged original test files and their exact source/SQL dependencies. Not a new proof of full repository regression, commercial ledger integration, artifact handoff, live provider cost finality, native D1, or hosted execution. Do not aggregate previous overlapping focused harness results as unique tests.

Release remains HOLD. No merge, deployment, remote schema change, production credit debit, or CI dispatch. Managed sessions remain inactive; bounded Responses API path is a separate candidate requiring verified cost/receipt and journal integration.
