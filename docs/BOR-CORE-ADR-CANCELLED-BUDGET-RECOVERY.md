# BOR Core decision record for pre-start budget recovery

Status: Offline evaluation for F4 and G4.

## Decision

An explicit local recovery call may release a reservation for a task whose scoped journal proves that the reserved step was blocked by a cancellation request at the next revision and has no recorded admission, run, or receipt. The same reservation stays held while an admitted run is stopping or its outcome is uncertain. The first case depends on the local invariant that a run must be admitted before dispatch can occur.

SQLite replays the journal under the same write lock as the release. The operation and reservation marker bind the task, step, reservation day, and counters. The transaction reduces the original day's global, pool, and account counters by the reserved amount, consumes the marker, and records the cancellation revision and proof digest. An exact replay returns the existing release result. Counter and proof writes roll back together. The record contains no provider payload or user-supplied evidence. Measured usage continues through the existing settlement path.

## Compatibility and rollback

Existing SQLite fixtures retain read-only diagnosis. Enable the prototype release by applying only the additive `CREATE TABLE IF NOT EXISTS core_task_budget_cancellation_releases` statement from `evaluation/core-task-budget-reservation.sql`. There is no historical release backfill. Stop new releases by withdrawing the explicit caller. Keep existing release records and consumed markers so a confirmed release remains distinguishable from missing evidence.

## D1 and post-start reconciliation

The isolated D1 adapter reads and replays the journal, then binds the exact plan, head and event history to a guarded counter update. The same ordered D1 batch writes the cancellation proof and reads it back. A zero-row update creates no proof. A partial update makes the proof insert fail so the batch rolls back. Replay checks the current scoped history, reservation, consumed marker and stored proof digest. The [D1 SQL transaction documentation](https://developers.cloudflare.com/d1/sql-api/sql-statements/#transactions) describes the transaction model.

Run the workerd rehearsal with synthetic data in a fresh, temporary D1 database. The script disables remote bindings and loads only the evaluation schema and the existing daily usage table. It checks overlap between releases, replay after a lost response, original UTC day attribution, changed history, foreign scope, an already admitted task, missing counters, and rollback on proof failure or a partial counter write.

```sh
bor_recovery_tools="$(mktemp -d)"
npm install --prefix "$bor_recovery_tools" --no-package-lock wrangler@4.165.0
WRANGLER_SEND_METRICS=false node tests/fixtures/probe-core-cancelled-budget-d1.mjs \
  "$bor_recovery_tools/node_modules/wrangler/wrangler-dist/cli.js"
```

Protected staging still needs the equivalent rehearsal with the actual D1 journal admission path and the staging Worker limits. A post-start release requires independent evidence for the exact provider operation and run. A verified usage outcome also needs the original pricing binding and replay protection. G4 stays open until these conditions are verified in the runtime.
