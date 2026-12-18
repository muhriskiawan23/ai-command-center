# BOR Core automation retention cursor — 2026-12-18

## Scope

This branch replaces the fixed first-page cleanup with a fair, keyset-based retention cursor on the dedicated Core automation checkpoint. It does not register a cron, provision resources, apply a migration, change production data, or activate the scheduler.

## Problem found on the current main baseline

The old opt-in cleanup selects the first 32 expired, unconfirmed proposals and then filters out rows that still have a receipt or consent reference. If the first 32 rows are protected, the delete affects zero rows and the next tick selects the same first 32 again. Later abandoned proposals can therefore starve indefinitely.

## Candidate change

- Add `src/core/automation/core-d1-automation-retention.js` with a 32-row keyset scan ordered by `(expires_at, consent_ref)`.
- Retain a separate cursor in `core_automation_retention_cursor`; protected rows still advance the cursor.
- Preserve confirmed proposals, consent receipts, and consent history. The 24-hour grace period remains.
- Verify the exact scheduler lease, retention cursor, page snapshot, and database clock inside one D1 batch. A failed guard aborts the batch; the lease is not released on partial cleanup.
- Remove the old boolean `true` retention mode. The new exact enable profile is `BOR_CORE_AUTOMATION_RETENTION_ENABLED=cursor-v1`; an omitted or explicit `false` value keeps retention disabled and does not require the additive schema.
- Add the dedicated scheduler profile `review-single-retention-cursor-v1`; all other profiles remain unchanged and default-off.

## Schema and activation boundary

The required additive schema remains only at `evaluation/core-automation-retention-cursor-schema.sql`. No file was added under `migrations/`, and no D1 database was modified. The new profile must not be enabled until the additive schema is separately reviewed and installed in an isolated environment. No cron is registered; production scheduler activation remains blocked pending hosted evidence and owner approval.

## Verification prepared

Run the repository SQLite lease/retention and scheduler integration suite with:

```sh
node --test tests/core-d1-retention-lease-integration.test.mjs
```

- Existing SQLite lease/retention integration now imports the actual `src/core/automation/core-d1-automation-checkpoint.js`.
- A native local Workerd/D1 probe is added at `tests/fixtures/probe-core-automation-retention-native-d1.mjs`.
- Run it with an already-installed exact-version Wrangler module path:
  ```sh
  # Replace 4.0.0 with the installed exact Wrangler version.
  BOR_LOCAL_WRANGLER_MODULE=/absolute/path/to/wrangler/module-entry.js \
  BOR_LOCAL_WRANGLER_VERSION=4.0.0 \
  node --test tests/fixtures/probe-core-automation-retention-native-d1.mjs
  ```
  The probe verifies the installed Wrangler package version before importing its local D1 proxy; it never downloads Wrangler.
- The probe covers 32 protected rows ahead of 40 abandoned rows, cursor progress, task uniqueness, and rollback/recovery after a rejected lease release.
- The scheduler integration test now also asserts fail-closed behavior for a wrong cron, a missing `noRetry` hook, unknown/legacy profiles, and any extra binding (including provider-secret-shaped keys). An isolated Node harness verified all four allowlisted profile mappings and these rejection cases; this is not a repository regression run.

## Current status

This branch is an unvalidated development candidate. The explicit-off checkpoint path passed a temporary Node 22 smoke check without the additive retention schema, and the legacy `true` enable value was rejected before a D1 read. This is not the repository lease/retention regression or native Workerd/D1 proof. No GitHub Actions workflow, deployment, production D1 operation, paid API, or external provider call was run or triggered in this continuation. Exact-head full regression and native Workerd/D1 proof remain required before a review PR or merge.
