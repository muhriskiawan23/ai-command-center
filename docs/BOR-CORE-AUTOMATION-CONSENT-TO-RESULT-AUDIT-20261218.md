# BOR Core Automation consent-to-result audit — 2026-12-18

## Scope

Read-only audit of the current experiment branch:
- consent proposal and confirmation;
- schedule ownership, versioning, expiry, and revocation;
- bounded scheduler scan and task enqueue;
- task journal acknowledgement and generic task readiness;
- Worker route, cron, Wrangler configuration, and migration boundary.

No production data, credentials, providers, or external actions were used. This audit does not enable Automation, install a cron, apply SQL, or deploy a Worker.

## Findings

### 1. Consent is bound to the exact owner and proposal

- `prepare` resolves the request-bound session, pins the admitted principal, checks that the workspace belongs to that user, and issues a short-lived proposal.
- The proposal digest binds the user, workspace, schedule, session reference, expected version, create/renew intent, interval, first due time, expiry, the `automations.review_due` action, and zero maximum cost.
- `confirm` requires the exact proposal and explicit `confirmed: true`. It checks proposal ownership, digest, expiry, current session, and database time.
- Schedule creation/update, proposal confirmation, one-shot consent receipt, and versioned consent row are written in one guarded D1 batch.
- Renewal is limited to a revoked prior schedule whose latest occurrence is completed or cancelled. It increments the consent version.

### 2. Scheduling rechecks consent at enqueue time

- The tick scans only due, non-revoked schedules and joins the exact current consent version.
- Missing, expired, or mismatched consent is ineligible.
- The enqueue operation re-reads and compares the exact schedule/consent/journal snapshot, then atomically inserts the task, initial journal, and occurrence and advances the schedule.
- The write is guarded by database time, current consent, and the scheduler checkpoint lease. A deterministic task key and unique constraints make exact retries idempotent.
- The scheduler only creates a canonical one-step `automations.review_due` journal. It does not call a connector or provider.

### 3. Owner acknowledgement and revocation are separate from execution

- Acknowledgement re-authenticates the exact request-bound session and rechecks current consent, schedule version, due occurrence, and journal snapshot inside guarded writes.
- Revocation is owner-scoped and atomically prevents future ticks; a pending review is cancelled.
- The acknowledgement writes fixed `review-start` and `review-finish` journal events. The resulting journal status `succeeded` means **the owner acknowledged/reviewed the reminder**. It is not evidence that an external automation action ran or completed.
- The task readiness classifier reserves this exact automation task for manual owner review. Reopening it through chat/API/Forge does not grant dispatch. Generic journal writes also reject the reserved automation task identity and review action.

### 4. No external task consumer is wired in this branch

The inspected production source path contains the scheduler, owner-scoped consent routes, read-only task projection, and manual acknowledgement. The generic task scheduler is advisory; its readiness result is not an execution permit. No production Automation consumer/connector dispatch path was found in the inspected `src/` tree. Evaluation-only task/agent dispatch prototypes are not production entrypoints.

**Important future gate:** before adding real Automation actions, build a dedicated execution adapter that revalidates owner, active consent/version, schedule revocation, due occurrence, approval, budget, idempotency, and action-specific permission immediately before each external side effect. Do not treat the current `succeeded` acknowledgement event as an execution receipt.

### 5. Production activation remains blocked

- The main Worker imports the Automation HTTP and scheduled handlers, but both are feature-gated.
- The checked-in `wrangler.jsonc` contains no Automation cron trigger and no Automation enable flags.
- The additive Automation/workspace/journal schemas are under `evaluation/`, not `migrations/`. No production migration was added.
- The separate `review-scheduler-worker.js` candidate exposes no HTTP API and has no deployment configuration in this branch.
- The compact release allowlist deliberately defers the tick flag to a later version; it does not add external task execution.

Therefore the source is an integration candidate, not an active production Automation service. Enabling flags alone would not be sufficient: schema review/install, exact native D1/Workerd evidence, UI/consent review, and separate owner approval are still required.

## Existing regression coverage inspected

The branch includes tests for:
- proposal digest, explicit confirmation, replay rejection, expiry, logout, and atomic rollback;
- owner/session fencing, cross-origin rejection, and session invalidation during writes;
- schedule consent expiry, revocation, version, due-time, snapshot, and duplicate-enqueue races;
- manual acknowledgement, cancellation, replay, and owner-scoped task projection;
- exact cron, retry-hook, profile, and binding fail-closed behavior;
- manual-only readiness for the reserved automation review task.

These tests were inspected but **were not executed on this exact branch head in this audit**. The native Workerd/D1 proof is also outstanding.

## Release decision

Keep Automation disabled. Do not register a cron, apply the evaluation SQL to production, or deploy this candidate as part of the current release. The next implementation milestone is the dedicated, consent-revalidating execution adapter plus native isolated D1/Workerd acceptance; only then consider a separately approved staging rollout.
