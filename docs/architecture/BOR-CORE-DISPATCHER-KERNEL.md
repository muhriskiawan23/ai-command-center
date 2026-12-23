# BOR Core Dispatcher Kernel — Design Contract

Status: additive prototype, draft PR #829. This document is a contract for a future trusted server composition; it is not a production-readiness claim.

## Scope

`src/core/dispatcher.js` composes trusted server ports for one step in a versioned Core task snapshot. It does not implement HTTP authentication, workspace ownership, D1 persistence, provider clients, billing, retries, or any capability adapter. It must remain unreachable from public routes until those pieces have separate evidence and review.

The canonical capability namespace is exactly: `chat`, `research`, `memory`, `automations`, `agent`, `forge`, and `studio`. An action must be namespaced by its capability. Registry metadata is not a permission grant.

## Required port invariants

| Port | Required invariant |
| --- | --- |
| `authenticate` | Derive the principal from a server-verified session; ignore identity claims in request data. |
| `authorizeWorkspace` | Prove current owner/workspace access and recheck session validity at write boundaries. |
| `loadTask` | Return a complete, validated version-1 journal snapshot scoped to that principal and workspace. The kernel independently rejects duplicate step IDs, unknown/self dependencies, malformed run/receipt pins and invalid step states before admission. |
| `authorizeStep` | Check current policy, capability permission, effect class, limits, deadline and admission evidence. |
| `verifyApproval` | Verify immutable approval against the exact owner, workspace, task, step, action, proposal digest, revision and expiry. Forge always requires approval, and any approval reference already stored on a step must match exactly. The verified approval evidence is deeply frozen and carried unchanged into reservation, intent, claim, dispatch, observation, settlement, release and reconciliation so each durable adapter can bind the same approval reference/digest. |
| `reserveBudget` | Create or return one immutable hold, bound to the exact approved operation and an idempotency key. Return its amount in integer micro-USD, no greater than the admitted ceiling. Unknown commit outcomes must be queryable; never guess whether a hold exists. |
| `persistDispatchIntent` | Persist the exact request/admission/reservation digest before the external side effect. |
| `claimDispatch` | Atomically compare the journal revision and all authorization/approval/reservation bindings, then win a unique one-shot claim. Concurrent losers must receive a definitive `claimed:false`; a lost acknowledgement is ambiguous. |
| `dispatchOnce` | Make one bounded provider/runner request only after a confirmed claim. No automatic retry, including on timeout or connection reset. |
| `observeOutcome` | Independently retrieve authoritative provider/runner status and usage, bound to the durable execution pin, and normalize the terminal outcome to `succeeded`, `failed` or `cancelled`. Actual cost above either the immutable hold or admission ceiling is quarantined for reconciliation, never silently settled. |
| `settleBudget` | Idempotently settle from verified actual usage; operation replay must return the same settlement, not debit twice. The settlement must reference the exact observed receipt. |
| `finishTask` | Atomically append the same observed receipt and terminal transition with revision fencing; the persisted receipt and settlement reference must match the verified settlement. |
| `releaseReservation` | Release only after durable proof that no dispatch claim was acquired. Bind the release to the same admission, verified approval evidence, reservation and operation digest. The release itself must be idempotent and auditable. |
| `markUncertain` | Persist a reconciliation fence for any ambiguous reservation, claim, dispatch, observation, settlement or finish outcome, retaining the same admission and verified approval evidence when present. It must prohibit further dispatch until independently reconciled. |

## Idempotency and ambiguity

Only a step already in the journal's `pending` state can be dispatched. A step in `awaiting_approval` must first pass the separate approval-observed journal transition; a successful approval check alone must not skip that durable state transition.

The caller-supplied `requestId` is passed as an operation key, but it is not proof of uniqueness or trust. A durable adapter must bind it to a canonical digest of owner, workspace, task, step, action, expected revision, admission, approval and reservation. Reuse with a different digest must fail closed.

A timeout does not prove a transaction failed. In particular:
- If reservation acknowledgement is lost, reconcile the hold by operation key; do not create a second hold.
- If claim acknowledgement is lost, retain the reservation and mark the task uncertain; do not release and do not dispatch.
- After a confirmed claim, any ambiguous provider/usage/settlement/finish result blocks retries and requires reconciliation.
- A definite `claimed:false` may release its unused reservation only through an idempotent, audited release operation.

The in-memory orchestration kernel cannot enforce these durable guarantees by itself. They are obligations of the ports and must be proven with concurrent D1 tests, failure injection, and replay tests.

## Data and deployment boundary

The existing `evaluation/core-task-journal.sql`, `evaluation/core-task-budget-reservation.sql`, and related `evaluation/core-d1-agent-*.js` files explicitly describe offline evaluation/rehearsal. They are not deployable production migrations or production adapters. Do not import them into the Worker runtime or use them to justify production D1 writes.

Before any route wiring, a separate reviewed implementation must establish:
1. A production-owned journal schema and migration strategy with bounded retention.
2. Atomic D1 compare-and-swap for task revision, unique claim, reservation, settlement and receipt pin.
3. A production session/workspace reauthorization boundary at each mutation.
4. Recovery queries for ambiguous operations, with no retry until authoritative reconciliation.
5. Integration tests against disposable isolated D1/Workerd, including concurrent duplicate requests and injected lost acknowledgements.
6. A security review of provider data handling, cost caps, logs, secrets and deletion/retention behavior.

No feature flag, route, cron, production migration, production D1 mutation, paid provider call or deployment is authorized by this kernel or its tests.
