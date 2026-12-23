# BOR Core — Production D1 Durability Design

Status: **design only — not an implementation, migration, authorization, or production-readiness claim.**

This document defines the persistence contract needed before the Core Dispatcher can be connected to a Worker route or any of the seven canonical capabilities. It is deliberately separate from the offline SQLite/D1 evaluation assets. No SQL migration, schema file, runtime adapter, route, feature flag, cron binding, or production operation is introduced here.

## 1. Scope and non-goals

The future persistence layer must provide a single durable, workspace-scoped record of task intent, approval, admission, one-shot dispatch, observed provider outcome, budget hold/settlement, and reconciliation state.

Canonical capabilities: `chat`, `research`, `memory`, `automations`, `agent`, `forge`, and `studio`.

This design does not authorize:
- provider or external side effects;
- payment gateway activation, customer billing, credit grants, or merchant settlement;
- production D1 schema changes or writes;
- route wiring, scheduled execution, or feature-flag changes;
- reuse of evaluation SQL or fixture adapters as production code.

The existing read-only `src/core/task-journal-read.js` remains read-only. Its caller must authenticate and authorize the owner/workspace before reading.

## 2. Trust and identity boundary

Every mutation must derive the principal from a server-verified session. Never accept `user_id`, workspace ownership, role, approval state, budget authority, or provider identity from request JSON.

For every mutation:
1. authenticate the current session;
2. authorize the principal against the workspace;
3. bind the task to the same owner/workspace tuple;
4. re-check session validity and workspace authorization inside the write transaction/fences;
5. compare the expected task revision;
6. reject stale, cross-workspace, replayed, or ambiguously committed operations.

All composite keys and foreign keys must include the owner and workspace scope where needed. A task ID alone is never a security boundary.

## 3. Logical records and invariants

These are logical entities, not proposed executable DDL. Exact table names, column types, indexes, and migration ordering require a separate schema review.

### 3.1 Task journal and append-only events

**Task journal** stores:
- owner ID, workspace ID, task ID;
- bounded canonical plan and plan digest;
- monotonically increasing revision;
- task lifecycle state and stop/reconciliation fence;
- creation/update timestamps and retention class.

**Task event** stores:
- the same owner/workspace/task scope;
- revision and unique event ID;
- event type and bounded canonical event payload;
- event digest and server timestamp.

Invariants:
- one journal head per owner/workspace/task;
- one event per task revision and unique event ID per task;
- event history is append-only; updates are prohibited;
- revision advances with a compare-and-swap (CAS) predicate against the expected current revision;
- journal head and event append commit atomically;
- readers reject gaps, duplicate revisions, unknown event types, invalid transitions, oversized records, and head/history disagreement;
- plans and events contain metadata only; never persist session tokens, secrets, raw provider payloads, or unnecessary personal content.

The current lifecycle model bounds revisions and event/plan sizes. Production retention and compaction must preserve verifiability and must not silently rewrite event history.

### 3.2 Operation registry and idempotency

A durable operation record is required for each mutation that can be retried after a timeout or lost acknowledgement.

Logical fields:
- owner/workspace/task scope;
- operation key supplied by a trusted server-generated caller;

**Kernel integration constraint:** the current draft dispatcher accepts two separate fields: `request.requestId` for client correlation and `request.operationKey` for the durable operation identity. The kernel requires the latter but cannot establish who generated it. A trusted Worker route must construct the dispatcher request internally and generate an opaque operation key (or derive a server-authenticated key from a canonical binding); it must never copy a client-supplied value into `operationKey`. The durable adapter must bind that key to the full immutable binding digest and reject same-key/different-digest reuse. Until the trusted route and adapter exist, operation-key trust is an explicit integration prerequisite, not a verified production guarantee.
- operation type and canonical binding digest;
- state: `prepared`, `committed`, `rejected`, or `uncertain`;
- immutable result reference/digest when known;
- timestamps and reconciliation metadata.

The uniqueness scope must prevent a duplicate operation key from being reused for a different binding. The protocol has two distinct digests because the operation key is needed before the budget reservation exists:

- **Pre-reservation identity digest:** principal, workspace, task, step, action, expected revision, admission digest, approval digest, and policy/version identifiers. The trusted Worker route derives a versioned opaque operation key from this canonical identity using server-only key material (for example, HMAC-SHA-256).
- **Full immutable binding digest:** the pre-reservation identity plus reservation reference, reserved amount, provider/model, pricing version and any other immutable budget/dispatch fields. The durable operation record pins this digest after the reservation is created and before dispatch intent is persisted.

Do not derive the operation key from the reservation reference: that creates a circular dependency because `reserveBudget` needs the operation key to create/query the reservation. Instead, the operation key is stable from pre-reservation identity, and the reservation is then immutably pinned to that key.

Rules:
- same key + same identity digest returns the existing operation and reservation state;
- same key + different identity digest is a hard conflict;
- after reservation pinning, the same key cannot be rebound to a different full binding digest, reservation reference, or reserved amount;
- a lost reservation acknowledgement is resolved by querying the existing reservation using the operation key; never create a second hold;
- a lost full-binding pin acknowledgement is resolved by reading the pinned digest by operation key; do not proceed to intent unless the exact digest is confirmed;
- key derivation version is stored/prefixed and remains resolvable for the entire retry/reconciliation retention window. Rotation must not silently derive a new key for an existing operation;
- operation keys are not authorization tokens;
- retention must exceed every supported retry and reconciliation window.

### 3.3 Admission and immutable approval evidence

Admission is a server-side decision bound to the exact operation:
- capability/action and effect class;
- permission and policy version;
- data classification;
- deadline and resource bounds;
- maximum cost in integer micro-USD;
- canonical admission digest.

Approval evidence is immutable and must bind:
- owner, workspace, task, step and action;
- proposal/target digest and task revision;
- approver identity and approval record reference;
- issued/expiry timestamps and policy version.

The persisted approval reference and digest must be revalidated at each mutation boundary. A live approval check must not bypass the durable journal transition from awaiting approval to approved/pending. Forge remains approval-required. Do not store raw approval UI content when a digest and minimal audit metadata suffice.

### 3.4 Dispatch intent and one-shot claim

Before any provider/runner call, persist a dispatch intent bound to the complete operation digest.

The dispatch claim must be unique for the approved step/revision/operation **and** mutually exclusive across every step in the same task revision. A per-operation unique key alone is insufficient: two different steps could otherwise both claim from the same stale task snapshot. The task head therefore needs a task-scoped active-operation fence (or an equivalent uniqueness constraint) acquired atomically with the claim. The same D1 transaction/batch must:
1. insert the operation claim only if the operation binding, intent, attempt fence and expected task revision match;
2. acquire the task-level active-operation slot only when it is empty and the task revision is unchanged;
3. transition the operation to claimed only if both claim and task-level fence were acquired.

Exactly one caller may win across all steps for a task revision. A confirmed loser must distinguish an already-active task claim from an invalid/stale operation.

The active-operation fence is cleared only by an explicit durable terminal/reconciliation transition that also advances or verifies the task revision. Lease expiry, process death, or a timeout must not clear it.

Required behavior:
- confirmed claim winner may invoke the adapter once;
- confirmed loser does not invoke the adapter and may release an unused hold only after durable proof no claim exists;
- lost dispatch-intent or claim acknowledgement is uncertain: retain the hold, fence the task, do not invoke the provider, and reconcile;
- after a confirmed claim, timeout/reset/unknown provider response never triggers automatic retry;
- a task with an unresolved claim cannot be dispatched again.

A separate execution/outbox record may carry adapter ID, bounded request digest, dispatch state, provider idempotency key where supported, and opaque receipt references. It must not contain credentials or raw request/response bodies by default.

### 3.5 Budget reservation and settlement

The dispatcher budget contract is technical metering only. It is not customer billing or payment activation.

A reservation must bind:
- owner/workspace/task/step;
- operation key and binding digest;
- admission and approval digests;
- provider/model and pricing version;
- reserved amount as a safe integer in micro-USD;
- state: `held`, `released`, `settled`, or `uncertain`.

A settlement must bind:
- exactly one reservation and operation;
- independently observed provider receipt;
- verified usage/evidence digest and pricing version;
- actual cost in integer micro-USD;
- settlement result reference.

Invariants:
- one logical hold per operation; no duplicate hold on replay;
- reservation amount cannot exceed the admission ceiling;
- a hold is released only after durable proof that no dispatch claim was acquired;
- a post-claim ambiguous outcome retains the hold and requires reconciliation;
- actual cost above either the hold or admission ceiling is quarantined, not silently charged or settled;
- settlement is idempotent and must reference the exact observed receipt;
- a settlement acknowledgement mismatch is treated as possibly committed and fenced for reconciliation;
- no second debit may occur on replay.

Provider invoice reconciliation remains a separate blocker. This design does not establish invoice correctness or authorize charging customers.

### 3.6 Reconciliation fence and recovery

Any ambiguous reservation, dispatch-intent persistence, claim, dispatch, provider observation, settlement, or task-finish acknowledgement must create or preserve a durable reconciliation fence. An intent write whose acknowledgement is lost is not proof that no worker can later claim it; do not release its reservation until the durable operation/claim state is reconciled.

The fence must identify:
- operation and task scope;
- last confirmed lifecycle stage;
- immutable binding digest;
- known reservation/claim/receipt/settlement references;
- ambiguity class and timestamps;
- reconciliation owner/status and evidence digest.

Recovery is read/verify/reconcile, not retry:
1. load the operation by its unique key and verify the binding digest;
2. inspect journal, claim, reservation, outbox and settlement records from a consistent snapshot;
3. query the provider only through an independently authorized, read-only status/usage verifier;
4. append a reconciliation event and update records atomically;
5. clear the fence only when authoritative evidence establishes one terminal result;
6. otherwise retain the fence and prohibit further dispatch.

A lease expiry, worker restart, or timeout is not proof that the external action did not occur.

## 4. Transaction and consistency contract

The production adapter must document which writes share a D1 transaction/batch and which require separate idempotent operations.

At minimum:
- journal revision CAS + append-only event + operation state transition are atomic;
- one-shot claim is protected by a unique constraint and revision/binding fences, plus an atomic task-level active-operation fence preventing two different steps from running concurrently;
- reservation creation is atomic with its operation binding and budget counter reservation;
- settlement is atomic with the settlement receipt pin and idempotency record;
- task finish references the same observed receipt and settlement;
- reconciliation updates never erase the evidence that caused the fence.

Every mutation must check affected-row counts or an equivalent explicit CAS result. A zero-row or contradictory result is not success. A lost acknowledgement is treated as unknown until a read-after-write query establishes the committed state.

Do not assume that application-level “check then insert” is concurrency-safe. Prove uniqueness and race behavior using simultaneous requests against disposable isolated D1/Workerd.

## 5. Retention, deletion, and privacy

Retention policy must be defined before production schema approval:
- raw user content and provider payloads should not be stored in the execution journal;
- retain only the minimum event, digest, receipt and audit metadata needed for safety, support and legal obligations;
- define separate retention windows for completed tasks, uncertain operations, budget evidence and idempotency guards;
- do not expire an unresolved operation or its idempotency guard while replay remains possible;
- workspace/user deletion must cascade or cryptographically erase eligible content without removing minimal financial/security evidence that must legally be retained;
- deletion must leave no orphaned reservations, claims, receipts, or provider artifacts;
- define backup/restore behavior so restored data cannot reopen a previously claimed operation or permit duplicate dispatch.

The deletion and backup design must be reviewed together with the existing backup/restore and data-deletion audit. No retention duration is asserted by this design.

## 6. Required verification before implementation can be considered

A separately reviewed implementation must provide all of the following:

1. Schema review: ownership, composite foreign keys, unique constraints, bounded columns, indexes, append-only enforcement, migration ordering and rollback strategy.
2. Migration isolation: demonstrate the exact pending migration list in a disposable database. Preserve the production migration guard; do not rename, delete or bypass synthetic billing migrations.
3. CAS/concurrency tests: simultaneous duplicate claims, duplicate reservations, duplicate settlements, stale revisions and cross-workspace attempts.
4. Failure injection: lost acknowledgement after every write boundary, worker termination between claim and provider call, provider timeout after acceptance, settlement/finish partial uncertainty.
5. Replay/recovery tests: same key/same digest, same key/different digest, duplicate provider receipt, expired lease, restore from backup and repeated reconciliation.
6. Security tests: session revocation, workspace membership changes, approval expiry/revocation, policy changes, forged IDs, oversized JSON, event tampering and unauthorized reads.
7. Data lifecycle tests: deletion, retention expiry, unresolved-operation holds, backup restore and orphan detection.
8. Observability review: structured logs with correlation IDs and digests only; no secrets, raw provider content or unnecessary personal data.
9. Cost controls: integer micro-USD arithmetic, maximum bounds, pricing-version pinning, provider usage evidence and invoice reconciliation.
10. Independent code/security review and an explicit production readiness approval before any route/flag/migration is proposed.

## 7. Relationship to existing repository assets

- `src/core/task-state.js` defines the current in-memory lifecycle transition model.
- `src/core/task-journal-read.js` is a read-only D1-shaped snapshot reader; it is not a writer or authorization layer.
- `src/core/dispatcher.js` in draft PR #829 is an orchestration kernel that relies on trusted ports.
- `evaluation/core-task-journal.sql`, `evaluation/core-task-budget-reservation.sql`, and `evaluation/core-d1-agent-*.js` are offline evaluation/rehearsal assets only. They may inform test cases, but must not be copied into production migrations or treated as approved production adapters.
- `docs/BOR-AI-PRODUCTION-D1-MIGRATION-GUARD.md` remains authoritative for the current migration safety restriction. Its guard must not be bypassed.


## 7.1 Repository schema inventory and production migration gate (2026-12-23)

A repository inventory was performed against `main` at `87a577d5a0aec9a34fdac2caf791e8d1b96ed654`. This is source-control evidence only; it does not inspect the live Cloudflare D1 database.

Observed facts:

- The production Wrangler binding `DB` targets `bor-ai-chat` and uses the root `migrations/` directory.
- The highest numbered root migration is `0041_chat_journal_message_identity.sql`. The root migration inventory does not define `core_workspaces`, `core_tasks`, `core_artifacts`, `core_task_journals`, or `core_task_events`.
- The corresponding workspace/task/journal definitions are currently in `evaluation/core-workspace-schema.sql` and `evaluation/core-task-journal.sql`; both explicitly identify themselves as offline candidates/prototypes, not deployable migrations.
- `src/core/task-journal-read.js` is a bounded, read-only D1-shaped reader. `src/core/task-journal-route.js` is a GET-only route gated by `BOR_CORE_TASKS_READ_ENABLED` and `BOR_CORE_JOURNAL_READ_ENABLED`; neither file creates the required tables.
- The repository's production migration guard blocks synthetic/payment billing SQL in the root migration directory. It must remain intact. A source-tree inventory is not the same as a remote pending-migration inventory, and no remote D1 schema or migration state was queried.

Consequences:

1. Do not implement a production writer against assumed table availability.
2. Do not copy the evaluation SQL into `migrations/` unchanged.
3. Do not enable either task-read flag merely because a local fixture passes.
4. Before proposing any migration, an authorized operator must obtain the exact remote pending migration list and a read-only schema inventory, then reconcile them with the production database's migration history. No remote apply is authorized by this design.

### Source compatibility inventory

The source-tree review also traced current production modules that issue SQL against these logical tables. This is a compatibility inventory, not proof that the corresponding tables exist in the live database:

| Existing source consumer | Logical tables referenced | Current DDL source found |
|---|---|---|
| `src/core/chat-research.js` | `core_workspaces`, `core_tasks`, `core_task_journals`, `core_task_events` | `evaluation/core-workspace-schema.sql`, `evaluation/core-task-journal.sql` |
| `src/core/task-view.js`, `src/core/task-journal-read.js`, `src/core/task-journal-route.js` | workspace/task/journal/event read model | Evaluation DDL above; reader and GET route do not create tables |
| `src/core/research-artifact.js` | `core_artifacts`, `core_artifact_versions`, `core_task_journals`, `core_task_events` | `evaluation/core-workspace-schema.sql`, `evaluation/core-artifact-handoff.sql` |
| `src/core/forge-d1-approval.js`, `src/core/forge-staging-http.js` | journal/events, artifact/version, `core_forge_draft_admissions` | `evaluation/core-task-journal.sql`, `evaluation/core-artifact-handoff.sql` |
| `src/core/task-recovery-snapshot.js` | workspace/task/journal/events, budget reservations, account pins, completions, settlements, cancellation releases | Evaluation workspace/journal/budget schema files |
| `src/core/usage-cleanup.js`, `src/daily-limits.js` | budget reservations and account pins | `evaluation/core-task-budget-reservation.sql` |

Additional evaluation-only domain tables include `core_chat_research`, `core_research_evidence`, and `core_task_outbox`, defined in `evaluation/core-chat-research.sql`, `evaluation/core-research-evidence.sql`, and `evaluation/core-task-outbox.sql`. These must be included in the dependency/compatibility review wherever the corresponding source paths are proposed for enablement.

**Important:** the first production schema proposal cannot be limited to two journal tables. It must inventory every source query, foreign-key dependency, trigger, cleanup path, and feature flag that may touch the workspace/task/research/Forge/recovery/budget family. Otherwise a partial migration could create a schema that passes isolated journal tests but breaks an existing capability or retention query.

### Required schema review decisions

| Area | Required decision before DDL |
|---|---|
| Workspace/task foundation | Confirm whether personal workspaces and task rows already exist in the live database, their owner keys, uniqueness, and deletion behavior. |
| Journal/event chain | Finalize revision-zero creation, event payload schema/version, lifecycle state projection, append-only enforcement, event-size limits, and bounded read strategy. |
| Operation registry | Choose durable operation and claim tables, unique scopes, key-version retention, and task-wide active-operation fence. |
| Budget ledger | Define technical metering ownership and account scope separately from commercial billing; pin currency units, admission ceiling, pricing version, provider receipt evidence, and quarantine states. |
| Recovery evidence | Define durable intent, claim, outbox, receipt, settlement, uncertainty and reconciliation records without persisting secrets or raw provider payloads. |
| Retention/deletion | Set retention classes and legal exceptions; prove unresolved operations cannot be deleted or replayed through restore. |
| Migration mechanics | Establish migration numbering after the verified live history, additive/rollback strategy, backup bookmark and restore proof, and a separate reviewed release approval. |

### Safe implementation sequence

- **Gate A — inventory only:** read the live D1 migration list and schema metadata using an explicitly authorized read-only procedure. Record database identity and timestamp; do not expose secrets or customer rows.
- **Gate B — schema design:** review exact DDL, composite foreign keys, uniqueness, indexes, triggers, migration ordering, deletion semantics, and compatibility with every existing query.
- **Gate C — isolated migration rehearsal:** apply the candidate chain only to a disposable local/isolated D1 database seeded from synthetic fixtures; test upgrade, rollback/recovery, foreign-key integrity and the existing migration-isolation scanner.
- **Gate D — adapter proof:** implement trusted session/workspace authorization, operation-key derivation, reservation pinning, journal CAS, claim fence, receipt verification, settlement and reconciliation in isolated code; run native Workerd/D1 concurrency and failure-injection suites.
- **Gate E — independent approval:** obtain database-owner, security and operations review before any production migration, route integration, feature flag, cron or deployment is separately proposed.

PR #834 contributes evaluation evidence only: its 30-test local Workerd/D1 proof is not a substitute for Gates A–E. The actual live D1 schema and pending migration list remain **unverified**.

## 8. Exit criteria for the design

This design is ready to inform an implementation proposal only after owners agree on:
- operation-key generation and retention;
- provider receipt and status-verification contracts;
- reservation/settlement ownership and technical-vs-commercial billing separation;
- deletion/legal-retention exceptions;
- recovery operator permissions and audit requirements;
- production schema ownership and migration sequencing.

Until then, keep the dispatcher dormant, keep PR #829 draft, and do not wire routes or enable production execution.


### 7.2 Expanded SQL dependency and DDL coverage audit (2026-12-23)

A second pass inspected the current `main` source consumers and the matching evaluation SQL assets. It expands the compatibility list above; it remains a repository-only audit and does not establish live D1 table existence.

**Application SQL consumers observed**

| Source area | Referenced table family |
|---|---|
| `src/core/chat-research.js` | `core_workspaces`, `core_tasks`, `core_task_journals`, `core_task_events`, `core_chat_research`, `core_artifact_versions`, `core_research_evidence` |
| `src/core/chat-workspace-memory.js` | `core_workspaces`, `core_chat_workspace_memory_settings`, `core_chat_workspace_memories` |
| `src/core/research-artifact.js`, `src/core/task-view.js` | `core_artifacts`, `core_artifact_versions`, `core_research_evidence`, task journal/event and task tables |
| `src/core/forge-d1-approval.js`, `src/core/forge-d1-admission.js`, `src/core/forge-d1-reviewed-patches.js`, `src/core/forge-staging-http.js` | `core_forge_draft_admissions`, `core_forge_reviewed_patches`, `core_forge_dispatch_tickets`, `core_action_approvals`, artifact/version and journal/event tables |
| `src/core/task-recovery-snapshot.js` | workspace/task/journal/event tables; `core_task_budget_reservations`, `core_task_budget_account_pins`, `core_task_budget_completions`, `core_task_budget_settlements`, `core_task_budget_cancellation_releases`, `core_local_openai_dispatches`, `core_model_context_grants` |
| `src/core/managed-agent-journal-pin.js` | `core_managed_agent_session_pins`, `core_task_events` |
| `src/core/studio-cleanup.js` | `core_studio_cleanup_pending`, workspace/task/artifact, chat workspace memory, automation schedule and consent tables |
| `src/core/usage-cleanup.js`, `src/daily-limits.js` | `core_usage_cleanup_cursor`, budget reservation and account-pin tables |
| `src/core/automation/core-d1-automation-enqueue.js` | workspace/task/journal/event plus automation schedule, consent, occurrence and tick-state tables |
| `src/core/automation/core-d1-automation-tick.js`, `core-d1-automation-consent.js`, `core-d1-automation-mutations.js` | automation tick/schedule/consent/proposal/receipt tables and task event mutations |

This is a bounded source-file inspection, not a claim that every SQL statement in the repository has been exhaustively enumerated. The source tree contains further automation, recovery, Studio, and Forge modules that must be included before a migration is finalized.

**Evaluation DDL assets found during this pass**

| Evaluation SQL file | Tables it creates |
|---|---|
| `evaluation/core-workspace-schema.sql` | `core_workspaces`, `core_tasks`, `core_artifacts` |
| `evaluation/core-task-journal.sql` | `core_task_journals`, `core_task_events`, `core_forge_draft_admissions`, `core_task_budget_policies` |
| `evaluation/core-task-budget-reservation.sql` | budget reservations, account pins, settlements, response guards, completions, cancellation releases |
| `evaluation/core-artifact-handoff.sql` | `core_artifact_versions` |
| `evaluation/core-chat-research.sql` | `core_chat_research` |
| `evaluation/core-research-evidence.sql` | `core_research_evidence` |
| `evaluation/core-task-outbox.sql` | `core_task_outbox` |
| `evaluation/core-task-inbox.sql` | `core_task_inbox`, `core_task_projection` |

The reviewed evaluation DDL does **not** provide a complete schema for every application consumer above. In particular, this pass did not find corresponding CREATE TABLE definitions in those reviewed SQL assets for the chat workspace memory tables, several Forge review/dispatch/approval tables, managed-agent session pins, cleanup cursor/pending tables, automation schedule/consent/occurrence/tick-state tables, local dispatch records, model context grants, or the full dispatcher operation/claim/reconciliation registry. Some may be defined in other repository SQL or migrations; their absence from this bounded list is not proof of absence from the repository or live D1.

**Deletion and retention implications**

- Workspace cleanup is dependency-aware: `src/core/studio-cleanup.js` deletes queued task rows before reclaiming a workspace and checks for remaining artifacts, chat workspace memory, automation schedules and consent history. Any proposed FK cascade or retention trigger must preserve this behavior and the intended consent/audit evidence.
- Budget cleanup and daily-limit queries read reservation and account-pin records. Deleting a workspace/task cannot orphan held reservations or erase unresolved settlement/reconciliation evidence.
- Journal/event history is consumed by recovery snapshots, Forge admission/approval, automation enqueue, and managed-agent session pin verification. Event deletion or compaction must preserve provenance and replay/recovery invariants.
- Artifact versions and research evidence are cross-referenced by task views, research handoff, and Forge reviewed-patch admission. Artifact deletion must account for producer task ownership, version digests and active references.
- The outbox/inbox/projection files are evaluation-only prototypes. They do not establish production dispatch or retention semantics.

**Required next design artifact:** before DDL, create a table-by-table matrix with (1) every production SQL consumer and feature-flag/route reachability, (2) authoritative CREATE TABLE source or explicit missing definition, (3) primary/unique/composite-FK/index constraints, (4) delete/update behavior, (5) retention class and unresolved-operation hold, and (6) migration owner/order. Do not infer cascade behavior from application cleanup code.


### 7.3 Live production D1 inventory — read-only, 2026-12-23

A live read-only inventory was completed against the Cloudflare D1 database selected by the production Wrangler binding, `bor-ai-chat`. The Cloudflare account and database were resolved from the authenticated Cloudflare connection and exact database name. All SQL was SELECT/metadata-only. The D1 query responses reported `rows_written: 0` and `changed_db: false`; no customer rows were selected.

**Database identity and inventory**
- Database name: `bor-ai-chat`.
- Database UUID: `d71231a9-9a04-471c-b904-d1bc843940aa`.
- Cloudflare D1 database version: `production`.
- Metadata reported 46 tables/views in the initial inventory; 24 names begin with `core_` (including support/cleanup tables).
- The live `d1_migrations` table contains 18 rows.
- `PRAGMA foreign_key_check` returned zero violations at the time of inspection.
- The live primary-region query response was served by D1 production infrastructure in WNAM/LAX. This identifies the serving location, not a claim about data residency or replication configuration.

**Important correction to §7.1:** the earlier repository-only statement that production D1 did not contain the workspace/task/journal/artifact foundations is superseded by live evidence. The live database does contain `core_workspaces`, `core_tasks`, `core_task_journals`, `core_task_events`, `core_artifacts`, and `core_artifact_versions`. The repository tree on `main` did not explain these live objects through root migrations; the exact historical creation/provisioning path remains unresolved.

**Observed live Core table families**
- Workspace/task/journal/artifacts: `core_workspaces`, `core_tasks`, `core_task_journals`, `core_task_events`, `core_artifacts`, `core_artifact_versions`, `core_task_outbox`.
- Research and Studio: `core_chat_research`, `core_research_evidence`, `core_studio_reports`, `core_studio_cleanup_pending`.
- Chat memory: `core_chat_workspace_memory_settings`, `core_chat_workspace_memories`.
- Forge: `core_action_approvals`, `core_forge_draft_admissions`, `core_forge_reviewed_patches`, `core_forge_dispatch_tickets`.
- Automation: `core_automation_schedules`, `core_automation_consents`, `core_automation_occurrences`, `core_automation_consent_receipts`, `core_automation_consent_proposals`, `core_automation_tick_state`, `core_automation_retention_cursor`.

**Live migration history**
The 18 recorded names, in the database's applied order, are:
`0001_auth_and_chat.sql`, `0002_daily_usage.sql`, `0003_user_memory.sql`, `0004_conversation_pinning.sql`, `0005_conversation_archive.sql`, `0006_chat_request_idempotency.sql`, `0007_answer_feedback.sql`, `0008_message_link_sources.sql`, `0009_public_api_keys.sql`, `0010_github_connections.sql`, `0011_search_provider_usage.sql`, `0017_web_search_v2_usage.sql`, `0018_web_search_v2_user_usage.sql`, `0019_account_recovery_codes.sql`, `0030_exa_search_provider_usage.sql`, `0012_image_jobs.sql`, `0016_image_chat_history.sql`, and `0040_image_commercial_jobs.sql`.

The applied order is not numeric filename order. Do not infer the next migration number from the final row ID. Notably, `0041_chat_journal_message_identity.sql` is not in this live history snapshot. The presence of live Core objects despite their absence from root migration history must be investigated; do not create duplicate tables or assume a clean migration chain.

**Critical missing dispatcher durability family**
The live schema lookup found no matching table for:
- `core_task_budget_reservations`;
- `core_task_budget_account_pins`;
- `core_task_budget_settlements`;
- `core_task_budget_response_guard`;
- `core_task_budget_completions`;
- `core_task_budget_cancellation_releases`;
- `core_local_openai_dispatches`;
- `core_model_context_grants`;
- `core_managed_agent_session_pins`;
- `core_usage_cleanup_cursor`;
- a durable operation registry, dispatch-claim table, task-wide active-operation fence, and reconciliation fence.

This means the current live database has useful Core domain persistence but does **not** have the complete durable technical budget/operation/claim/recovery layer required by the dispatcher contract. The absence statement is limited to the inspected live `sqlite_master` table inventory at the recorded time.

**Live schema/relationship observations**
- The live DDL for workspace/task/journal/artifact, Forge, approval, Research, Studio, chat memory and automation tables was inspected from `sqlite_master`.
- Composite owner/workspace/task foreign keys and uniqueness constraints exist in several of these objects; exact definitions are in the live database, not in an approved root migration chain.
- A live trigger inventory found workspace cleanup, chat-research cleanup, Studio-report cleanup, event-to-outbox enqueue, and G10 cleanup witness triggers. Cleanup logic checks multiple dependent families and must be preserved.
- `core_task_events` has primary-key revision uniqueness and per-task event-ID uniqueness. The inspected DDL alone does not establish immutability: no event update/delete prevention trigger was found in the live trigger inventory. Do not call the event log immutable until enforcement is added or independently proven.
- `core_task_outbox` is populated by an AFTER INSERT trigger on `core_task_events`; it is not evidence of a dispatcher operation claim or provider receipt ledger.
- The inspected live `core_studio_cleanup_pending` has a primary key but no declared foreign key in its DDL. Cleanup witness triggers are additional behavior that must be included in deletion rehearsal.
- The live `core_automation_tick_state` has a singleton row shape and lease columns, but this is an automation tick coordination record, not a generic task dispatch claim.

**Safety and scope**
This inventory did not select rows from user-owned Core/business tables, did not read customer content, and did not call any D1 write, migration, import, export, restore, or deployment endpoint. It does not prove backup recoverability, historical provenance, data correctness, or the full runtime query compatibility of every module.

**Updated Gate A result:** read-only live inventory is complete for database identity, table names, migration history, selected live DDL, triggers, indexes and FK check. Gate A remains partially open until the live objects are reconciled with their authoritative source/provisioning history and the full route/feature-flag consumer matrix is completed. Gate B schema approval, isolated migration rehearsal, adapter proof, and independent release approval remain not started/not passed.


### 7.4 Trigger/index hardening observations and recovery implications

The live trigger inventory contained:
- `core_task_event_outbox` (AFTER INSERT on `core_task_events`);
- `core_chat_research_cleanup` and `core_chat_workspace_cleanup`;
- `core_studio_report_cleanup`;
- `bor_g10_v750_cleanup_enqueue` and `bor_g10_v750_cleanup_release`.

No live trigger was found that rejects UPDATE or DELETE of `core_task_events`. The table primary key and unique event ID prevent duplicate keys, but do not by themselves make history append-only. Existing application code and evaluation tests include direct event mutation for synthetic integrity/failure tests; production event immutability must be established through a reviewed DDL/permission strategy before it is claimed.

The outbox trigger creates one `core_task_outbox` row per inserted event revision. This is a journal projection/queue primitive, not a one-shot provider dispatch claim: it has no operation-key binding, provider dispatch state, task-wide active-operation slot, reservation reference or settlement evidence in the live DDL inspected.

The live workspace deletion graph is nontrivial. `core_chat_research_cleanup` deletes associated task rows and conditionally reclaims a workspace only when no queued cleanup, tasks, artifacts, memory settings, automation schedules, consent receipts or consent proposals remain. Separate triggers enqueue Studio cleanup work and maintain G10 witness rows. Any new FK, cascade, event immutability trigger or cleanup change must be rehearsed against this complete trigger graph; a blanket CASCADE could break lifecycle/retention semantics.

### 7.5 Exact source/repository vs live-history mismatch

The live `d1_migrations` records 18 applied names and does not contain `0041_chat_journal_message_identity.sql`, although that file is present on repository `main`. The applied migration order is nonnumeric and includes `0030_exa_search_provider_usage.sql` before `0012_image_jobs.sql`, `0016_image_chat_history.sql`, and `0040_image_commercial_jobs.sql`.

This cannot be treated as a normal Wrangler pending list by comparing names alone. A designated owner must run the repository's reviewed read-only migration-list procedure using the pinned configuration and the exact commit being reviewed, then compare its exact pending set with this metadata snapshot. Do not apply `0041` or any other migration as a side effect of this documentation update.

### 7.6 Updated audit exit gates

- **Gate A1 — identity and inventory:** passed for database identity, tables, selected DDL, triggers, indexes, migration records and FK check at the time of read-only inspection.
- **Gate A2 — migration reconciliation:** not passed. Remote Wrangler pending-list output and historical provisioning evidence for live Core objects remain outstanding.
- **Gate A3 — consumer/reachability matrix:** in progress. Source search is bounded; each query consumer must be mapped to the actual production route, auth fence and flags.
- **Gate B — schema review:** not passed. Event immutability, budget/operation/claim schema, FK/trigger interactions, retention and deletion need decisions.
- **Gate C — isolated rehearsal:** not started for a production candidate. Existing PR #834 remains evaluation-only.
- **Gate D — trusted adapter proof:** not passed. PR #829 is an orchestration kernel with no production durable adapters or trusted route integration.
- **Gate E — independent release approval:** not requested or granted.

No production route, flag, cron, migration or deployment is authorized by this inventory.


### 7.7 Route / feature-flag / live-schema compatibility matrix (source review 2026-12-23)

This matrix separates four facts: source module presence, main-router wiring, live feature exposure, and persistence readiness. A flag that exposes a bounded read/review route does not authorize autonomous dispatch.

| Domain | Main source / route evidence | Live persistence evidence | Live config / reachability evidence | Compatibility decision |
|---|---|---|---|---|
| Chat | `src/index.js` owns `/api/chat`, provider failover/budget wrappers and chat persistence. It also imports the task-attempt claim/status helpers. | Existing chat tables and Core workspace/task foundations are present. | Existing production Chat is deployed, but production Worker source is older than reviewed main. Durable Core admission and strict provider dispatch remain deferred/default-off. | Preserve Chat behavior. Do not equate existing chat attempt controls with generic Core operation claims or budget settlement. |
| Tasks / Journal | `src/core/task-view.js`, `task-journal-route.js`, `task-journal-read.js`; read routes are imported in `src/index.js`. | `core_workspaces`, `core_tasks`, `core_task_journals`, `core_task_events` exist live. | `BOR_CORE_TASKS_READ_ENABLED`, `BOR_CORE_JOURNAL_READ_ENABLED`, `BOR_CORE_JOURNAL_LIST_ENABLED` are bounded Phase One flags. | Read projection is reachable; it is not a generic write/dispatch runtime. Live events have no observed UPDATE/DELETE rejection trigger, so append-only remains unproven. |
| Research | `src/core/chat-research.js`, `research-artifact.js`, `tiered-research-bridge.js`; main router imports saved evidence and artifact handlers. | `core_chat_research`, `core_research_evidence`, workspace/task/journal/artifact families exist live. | `BOR_CORE_RESEARCH_HANDOFF_ENABLED` is enabled in the inspected compact release config. | Basic Research and saved evidence handoff are exposed; full unified egress/privacy and artifact lifecycle acceptance remain open. Existing Tavily Extract direct-to-provider path is not covered by Worker's VPC binding. |
| Memory | `src/core/memory-bridge.js`, `chat-workspace-memory.js`; workspace memory route and write fence are wired in main. | `core_chat_workspace_memory_settings`, `core_chat_workspace_memories` exist live; paired cleanup schema marker was observed. | `BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED` is enabled in live compact config. | Per-chat workspace memory is enabled; it is not a general shared project/task memory service. Consent revocation cannot make already-dispatched provider data atomic. |
| Automations | `src/core/automation-runtime.js` and `core-d1-automation-route.js` expose consent/prepare/confirm/revoke/list plus scheduled tick path. | Schedule, consent, occurrence, receipt/proposal, tick-state and retention-cursor families exist live. | `BOR_CORE_AUTOMATIONS_ENABLED` is enabled; compact config v1 does not admit `BOR_CORE_AUTOMATION_TICK_ENABLED`. Live Worker cron inventory was empty. | HTTP consent/review operations are exposed; scheduled execution is OFF. Do not infer an active autonomous scheduler from schedule tables or tick code. |
| Agent | Managed Agent and bounded Responses transports plus lifecycle helpers exist in source/evaluation. | Required managed-agent session pin / budget / operation durability family was not found in live D1 inventory. | No Agent dispatch route is imported/wired into main `src/index.js`; related flags remain deferred. | Transport prototype only. No customer-facing Core Agent dispatch. |
| Forge | Approval/admission/reviewed-patch/dispatch-ticket stores and private runner transport exist; Forge HTTP staging handler is separate. | Live approvals, draft admissions, reviewed patches and dispatch tickets exist. | Forge staging handler is not wired in main router; `BOR_FORGE_STAGING_ENABLED` is deferred/off. | Persistence for review/admission exists, but not proof of a live runner execution path, isolated execution, effect receipt or task-wide claim. |
| Studio | Saved report, Research artifact, inspect, document coverage, image and voice modules exist; main imports Research/Studio routes. | `core_studio_reports`, `core_studio_cleanup_pending`, artifact/version/evidence families exist live. | Report, inspect and report-store flags are enabled in compact config; image and voice generation gates are separately false. | Research/report/inspect routes exposed. Image/voice generation remains OFF; media quality, retention and deletion acceptance remain separate gates. |
| Budget / dispatch / recovery | Evaluation-only reservation, local OpenAI dispatch, model-context and recovery code reference a multi-table durability contract. Main recovery runtime is guarded by deferred flags. | No live table found for budget reservations, account pins, settlements, response guard, completions, cancellation releases, local OpenAI dispatches, model-context grants or managed-agent session pins. | Durable chat admission, strict provider dispatch and OpenAI recovery read remain deferred/off. | Hard blocker for autonomous provider dispatch. Evaluation SQL is not production migration material. |

**Route wiring rule:** only routes imported and dispatched by the main Worker count as main-router reachability. Separate staging handlers, evaluation modules, synthetic hosted workers and unit tests are evidence of code/test coverage only; they are not customer-facing routes.

**Compatibility risks to carry into schema design**
1. The current read routes depend on owner/workspace authorization performed by their caller. Every future write adapter must receive a revalidated authenticated principal and workspace membership; never trust user/workspace IDs from request bodies.
2. Research and Studio cleanup is coupled to chat replacement/deletion triggers. New FKs or cascades must preserve standalone tasks, memory and automation while removing only derived evidence/artifacts according to the established cleanup contract.
3. Automation tick coordination (`core_automation_tick_state`) is not a generic task-wide active-operation claim.
4. Forge admission and dispatch-ticket tables are not a provider/runner receipt ledger and do not prevent two independent capability adapters from claiming the same task.
5. Legacy chat provider quota/failover accounting is not equivalent to a task-scoped reservation, one-shot provider dispatch, measured usage settlement or unknown-outcome reconciliation.
6. Main source imports several capabilities, but deployment parity remains unproven: the active production Worker source commit recorded in the seven-capability evidence matrix is older than reviewed main.

**Gate A3 status:** source/route/flag mapping completed for the nine domain groups above at the reviewed source snapshot. Gate A3 remains **partially open** until every SQL statement in all consumers is enumerated and compared with the full live DDL, and exact live Worker version/config inventory is refreshed. This matrix is an architectural reachability assessment, not a per-query proof of runtime compatibility.
