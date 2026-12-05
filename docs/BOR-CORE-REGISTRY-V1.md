# BOR-005 — Registry metadata spike and architecture decisions

Status: preparatory batch, isolated from runtime. Extends BOR-004; not a callable tool dispatcher.

## Owner policy (tracker #520)
Roadmap compatibility is the governing constraint. Existing code may be retained, refactored, replaced or retired based on evidence. No legacy implementation is mandatory. Changes to persisted data require migration and rollback; release, spend, and safety gates remain.

## Preliminary gap matrix (baseline a7bf199)
- Chat: src/index.js combines session checks, request admission, context, model calls and persistence. Extract boundaries gradually; preserve proven security invariants, not the monolithic implementation.
- Models: model-gateway.js plus provider wrappers are useful but not a unified task-level policy. Keep Luna as chat target and Sol as Forge target; normalize provider result and receipt contracts before routing changes.
- Data: current user/conversation scoping and chat idempotency exist. A shared project/task/artifact scope was not located in the initial source search. Verify schema comprehensively before designing additive migrations or replacing tables.
- Tooling: plugin-runtime.js has GitHub-specific read-only discovery, budget and execution; generalize metadata first, then use server-side adapters and policy rechecks. Never rely on model-provided permissions.
- Task engine: image-jobs.js is a domain-specific job lifecycle; do not assume its state machine supports arbitrary agent tasks. Define durable cross-module state, checkpoints and outbox before expanding.
- Billing: quota and provider cost primitives exist; distinguish monetary provider cost from customer credits. Reconcile ledgers before centralization.
- Forge: independent lab; bind cross-service task/run, repo, immutable base/diff and approval. No live model or write test in this spike.

## This batch
Metadata-only registry indexes validated immutable descriptors by stable key. Duplicate keys rejected, deterministic listing, bounded size, unknown lookup returns null. Does not execute handlers, resolve schemas, authenticate callers or mark capabilities available. No real tool registrations. Limit of 256 descriptors provisional.

## Next dependency gates
Complete architecture and database inventory; define server-derived context adapter, strict schema resolution, capability admission, cost reservation, approval receipt, idempotency, and output provenance before any runtime dispatch. Re-evaluate existing components against the seven-capability architecture; document ADR and migration for intentional behavior changes. Tests must verify new desired behavior rather than preserve obsolete implementation.

No runtime wiring, DB migration, paid calls, or deployment.
