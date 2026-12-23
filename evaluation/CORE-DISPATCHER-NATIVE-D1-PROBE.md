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

The first 10-test native run passed on the previous probe revision. A follow-up test now strengthens the claim model by reserving a task-level active-operation slot, preventing two different steps at the same task revision from both claiming. This additional test is pending native rerun.

- Initial candidate PR head: `d87b07d6eafae90705963e0cf0e2d6c735b73fc4`; run `51371947969`: **10/10 passed**.
- Task-fence follow-up head: `7b665a0706d7da5f5a03ff8ef87774f085ea7a51`; run `51372352759`: **11/11 passed**.
- Latest candidate PR head: `698fbe0b2dfc6d1b023a356800647d7e4eda33ec`; run `51372725975`: **12/12 passed, 0 failed, 0 skipped** (TAP duration approximately 6.3 seconds).
- Runner: Node `v22.23.5`, Wrangler `4.165.0`.
- The latest run additionally proves concurrent same-key/same-digest operation registration is idempotent.
- Execution used a temporary local Workerd/D1 binding; Cloudflare account token, account ID, OpenAI key, remote database, deployment and provider calls were empty/disabled.

This is reproducible local native D1 evidence for the synthetic protocol only. It does not establish hosted production D1 behavior or complete Core Dispatcher integration.
