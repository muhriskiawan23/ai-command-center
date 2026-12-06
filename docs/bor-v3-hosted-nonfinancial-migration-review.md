# Hosted Core additive migration — staged review
Baseline application: 5a37697c564eab377a47918f6d6c6e4362b4b0bc (#604).
Staging Worker v13: 3d1f4ffc-b61d-4ea0-89af-4c0745c94d4b.
Target for eventual reviewed staging installation: bor-ai-v3-isolated-staging-20261130 (b3df3d18-d572-428d-bce5-c1442a71f90f).
Synthetic hosted rehearsal target ONLY: bor-ai-core-rehearsal-20261206 (7c16fff2-84b4-4fc1-b055-55823e880cb8).
Production and shared staging are prohibited targets. This document does not authorize remote DDL.

## Phase A: nonfinancial schema review
Pin the two exact SQL sources, in order:
- evaluation/core-studio-reports.sql (Git blob 36f90b59e80264056bacf6e1f4d280aa6daed900): table core_studio_reports, index core_studio_reports_source, trigger core_studio_report_cleanup.
- evaluation/core-task-outbox.sql (Git blob f8c00a39cbfcc25e5db97952167bbf2ba5884f6d): table core_task_outbox, trigger core_task_event_outbox.

Five new objects. Both sources are explicitly offline prototypes, not deployable migrations. Convert them into a separately reviewed hosted migration only after validating the dependencies, transaction behavior, cascading deletes and recovery on disposable hosted D1. No blind remote evaluation-file execution. No IF NOT EXISTS masking drift. Outbox install requires zero existing events; recheck immediately before application with writers disabled. Existing event/outbox rows are never discarded or fabricated.

Required baseline exact schema:
- evaluation/core-workspace-schema.sql 875e104bacd96b9d4e61c533b4dd590e4a950f95
- evaluation/core-task-journal.sql 425009cd5e1a63582d0cc601fef549e0c4e7c414 (prefix before CREATE TABLE core_task_budget_policies)
- evaluation/core-artifact-handoff.sql 23de3a855a9150db2d504ffc3a4183a3292f5e55
- evaluation/core-research-evidence.sql 8b56dba78b7585151387bcce0a2f04a98360eeaf
- evaluation/core-chat-research.sql 6be91ad175f17c0c724351e12993dcaef04f435a

Observed staging: eight checked Core tables are empty; five Phase A object names absent; foreign_key_check empty. Existing owner login/session is real staging data, not disposable. Do not log content, emails, IDs or session material.

## Rehearsal and release gate
1. Pin source, build expected sqlite_schema using actual SQL on local SQLite, compare existing baseline definitions with hosted read-only metadata (not names alone).
2. Inventory the separate rehearsal D1 and every Worker binding. Confirm no real data or Worker bindings, preserve existing synthetic fixtures. Prepare separate additive baseline + Phase A migration artifact with no financial schema.
3. Validate actual D1 transaction semantics using one batch per atomic phase; never split triggers on semicolons or assume explicit BEGIN/COMMIT is supported by D1. Reject partial installation and duplicate replay. Verify foreign keys, exact objects, synthetic outbox emission, duplicate revision, cascade behavior and preexisting fixture counts. Document restore boundary before writes.
4. Before staging change, require review of exact migration digest and a verified backup/restore mechanism that preserves existing owner/session data. Check all 13 Core flags remain false, no paid bindings, no alternate staging writers, empty events, no partial objects and exact DB ID. Stop on drift.
5. After approved additive install, read back exact schema and integrity, compare preexisting table counts without reading personal content. Keep every flag off. Rollback app independently to v9 if needed; do not drop schema or restore an old database over newer user/session writes. Destructive schema rollback requires separate reviewed recovery plan.
6. Separately review scoped nonfinancial feature flags and authenticated smoke checks. No provider calls or Core recovery/financial pilot activation.

## Phase B: held financial/recovery schema
The remaining 50 objects in the prior 55-object local rehearsal include recovery budget policy, reservations, account pins, dispatch, model context, terminal proof and retention dependencies. Their offline SQL contains financial cascade/retention semantics and explicitly forbids remote application. Keep them out of Phase A. G10/UMI-012 remain HOLD until independently verified billing and retention policy, reviewed hosted migration and rollback are available.

Local D1 rehearsal previously passed all 55 additions, data preservation and trigger behavior. This supports preparation, not hosted migration authorization. No production changes, paid inference, or real credit transactions.
