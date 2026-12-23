# Core Dispatcher native local D1 probe

Status: **native local proof candidate; not production integration**.

Run with Node 22 and an already-installed pinned Wrangler 4 module:

```sh
node tests/fixtures/probe-core-dispatcher-native-d1.mjs /absolute/path/to/node_modules/wrangler/wrangler-dist/cli.js
```

The probe creates a fresh, non-persistent local Workerd D1 binding using `getPlatformProxy`. It never reads the repository Wrangler config, production database IDs, account credentials, provider secrets, or live services.

It checks server-derived HMAC operation identity, immutable digest conflict, atomic D1 batch rollback, concurrent idempotent intent writes, lost intent acknowledgement fencing, concurrent single-winner claims and task-level single-active-step fencing, concurrent same-key/same-digest operation registration, lost claim acknowledgement without provider execution/replay, worker crash after committed claim without uncertainty update, attempt-token mismatch, and stale revision rejection.

The probe deliberately uses only synthetic `eval_*` tables created in the disposable local database. It is not a deployable schema, production migration, Core Dispatcher adapter, Worker route, budget ledger, provider settlement, or hosted D1 proof. Local Workerd/D1 results do not establish production D1 configuration, tenant authorization, provider accounting, or release readiness.

## Recorded execution

- Earlier local native D1 runs: 10/10, then 11/11, then 12/12 passed as the test matrix expanded.
- Latest native D1 candidate head: `bd8c0bf6c84e5ec9c1ed227a0d5a507490b9c333`; GitHub Actions run `51373787242`: **15 passed, 0 failed, 0 skipped** (TAP duration approximately 7.0 seconds).
- Runner: Node `v22.23.5`, Wrangler `4.165.0`.
- The latest tests prove that the versioned operation key derives from pre-reservation identity, while the full binding digest (including reservation reference/amount) is pinned afterward. A reservation cannot be rebound to another reference/amount under the same operation key.
- The native run used a temporary local Workerd/D1 binding; Cloudflare account token, account ID, OpenAI key, remote database, deployment and provider calls were empty/disabled.
- A follow-up workflow revision adds the offline SQLite contract suite to the same CI job; that combined workflow rerun is pending.

This is reproducible local native D1 evidence for the synthetic protocol only. It does not establish hosted production D1 behavior or complete Core Dispatcher integration.
