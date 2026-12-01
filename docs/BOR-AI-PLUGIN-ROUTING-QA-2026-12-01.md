# Plugin routing QA — 2026-12-01

Base: release/bor-ai-v3-integrated-20261130 at 33a4ebe5d4da78e460dd0acb61bf0e8eb2ad0041.
Candidate source adds Indonesian repository intent, disambiguates homework PR, and validates strict read-tool arguments before the OAuth connection lookup.

Local Node 22.16.0: syntax checks for both candidate modules passed. Two new runtime admission tests passed, zero failed/skipped. The runtime and request guard copies independently matched Git blob hashes 2d970eefc2b4f1d447a1419685931c2050f69fd1 and 9d77caad26cc0ef797dd7f6ae03e71a57becd028. The two new test bodies were copied from the additions committed in 3e7450c7f60c9263a2448bbb3ac734301830649b; OAuth, metering and quota dependencies were replaced with local throwing stubs. Six malformed requests were rejected with zero database lookups, and four bilingual intent assertions passed. This does not test live OAuth, successful repository reads, provider billing, full integration, or browser behavior.

Production v698 remains untouched. No deployment, provider calls, credentials, or CI execution in this work. Full regression and isolated staging validation remain required before promotion; earlier clone DNS limitation remains unresolved. This branch is not a release approval.

## Tool loop and cost-bound validation

Candidate code at 4a2f1b7280924dc6435f39814ac8af6166ef54fa. The final permitted GitHub read now disables further tool definitions for the answer-only inference; an unexpected further tool call returns an honest incomplete-result notice rather than starting an additional inference. No change to authentication or quota limits.

Local Node 22.16.0: 6/6 tests in plugin-result-budget.test.js passed, including 2 new read-cap tests. Both the result-budget module and test file matched their Git blob hashes (4e057bfe7653832f6ee3ae875ac69632727698b7 and 67fb0edd6866d8478206cb4e0ae08ead4e3762c4). Four additional local simulations of the copied engine loop passed (batch cap, sequential reads, denied reservation, actual-input rejection); mocked model, database reservation and GitHub adapter. The simulations do not constitute a full Worker integration run. Direct Git access again failed with DNS resolution for github.com. No live OAuth, API provider requests, CI runs or production deployment in this session. Keep release v698 unchanged until full regression and authorized staging validation are available.

## Real metering regression, 2026-12-01

The preceding mocked-loop test missed a functional defect: 2 x 36,000 result bytes + 8,192 overhead exceeded the 80,000 input ceiling even before message and schema bytes. Reproduced with exact runtime, credit-metering and daily-limits source and real in-memory SQLite. Prior two-action reservation returned input_limit; one-action reservation succeeded. Reduced per-result bound to 32,000 bytes, keeping the input ceiling, daily USD 0.10 cap and two-read execution cap unchanged.

Node 22.16.0: 3/3 new SQLite reservation tests and 6/6 changed-module regression tests passed, zero failures or skips. Source blob hashes independently matched GitHub for runtime 38462daf47f22931a3e3611928dd63ea5eb922f0, guard 9d77caad26cc0ef797dd7f6ae03e71a57becd028, credit metering 5c6432c9a99f141b86c6dd48b4952851a4fedcd4, daily limits d8666e7e55c016207425f54c4cd6d32962fd2b34, result budget 549c18ed4331bec9ba9a8e03880106e14d160814, and new tests 7add776dfabe64a933810e34ba3114ed63c0a0d3. D1 adapter simulated with actual SQLite; OAuth, HTTP and error helpers stubbed, not invoked by tested path. This is targeted regression, not a full Worker test. Direct repository DNS failure persists. No CI, remote provider calls, deployment or production configuration mutation.
