# BOR Core decision record for pre-start budget recovery

Status: Offline evaluation for F4 and G4.

## Decision

An explicit local recovery call may release a reservation for a task whose scoped journal proves that the reserved step was blocked by a cancellation request at the next revision and has no recorded admission, run, or receipt. The same reservation stays held while an admitted run is stopping or its outcome is uncertain. The first case depends on the local invariant that a run must be admitted before dispatch can occur.

SQLite replays the journal under the same write lock as the release. The operation and reservation marker bind the task, step, reservation day, and counters. The transaction reduces the original day's global, pool, and account counters by the reserved amount, consumes the marker, and records the cancellation revision and proof digest. An exact replay returns the existing release result. Counter and proof writes roll back together. The record contains no provider payload or user-supplied evidence. Measured usage continues through the existing settlement path.

## Compatibility and rollback

Existing SQLite fixtures retain read-only diagnosis. Enable the prototype release by applying only the additive `CREATE TABLE IF NOT EXISTS core_task_budget_cancellation_releases` statement from `evaluation/core-task-budget-reservation.sql`. There is no historical release backfill. Stop new releases by withdrawing the explicit caller. Keep existing release records and consumed markers so a confirmed release remains distinguishable from missing evidence.

## D1 and post-start reconciliation

The Worker binding requires D1-managed transactions. A future D1 candidate must bind the validated plan and cancel-event identity to the current journal head inside the SQL write condition, alongside the reservation, counter and marker predicates. Counter and release-record changes need a guarded statement and an ordered atomic batch or a trigger in the same database. A guarded statement affecting zero rows is a normal result, so the release record must also depend on the successful guarded transition. The [D1 SQL transaction documentation](https://developers.cloudflare.com/d1/sql-api/sql-statements/#transactions) describes the transaction model.

Before enabling D1 recovery, rehearse contention with journal admission, replay after response loss, UTC rollover, rollback on metadata failure, and a missing or changed counter against isolated D1. A post-start release requires independent evidence for the exact provider operation and run. A verified usage outcome also needs the original pricing binding and replay protection. G4 stays open until these conditions are verified in the runtime.
