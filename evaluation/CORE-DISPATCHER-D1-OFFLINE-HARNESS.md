# Offline Core Dispatcher durability harness

**Status: offline evaluation only.** This harness uses Node's built-in SQLite implementation to exercise operation identity, immutable binding digests, intent persistence, claim fencing and lost-ack recovery. It is not Cloudflare D1, a production adapter, a migration, or authorization to wire a Worker route.

## What it checks

- A trusted helper creates an opaque server-side operation key; client `requestId` remains correlation metadata.
- The key is bound to a canonical SHA-256 digest covering owner/workspace/task/step/action/revision/admission/approval/reservation.
- Same key + same digest is idempotent; same key + different digest fails closed.
- Intent is bound to the operation digest and an ephemeral per-attempt token.
- Claim requires the exact intent, digest, token, and current task revision.
- Lost intent/claim acknowledgements are fenced as uncertain; a later claim/replay is denied.
- Stale revisions and wrong attempt tokens cannot claim.

## Important limitation

SQLite transaction behavior here is a local semantic rehearsal only. It does not prove D1 batch atomicity, Cloudflare Workerd behavior, cross-isolate concurrency, session reauthorization, provider execution safety, reservation/settlement correctness, or production readiness. The ephemeral attempt token is a proposed fencing input for a future trusted adapter; it is not wired into PR #829's kernel or Worker route. A separate D1-specific implementation and disposable D1/Workerd concurrency/failure-injection suite remain mandatory.

Run with Node 22+:

```sh
node --test evaluation/core-dispatcher-d1-offline-harness.test.js
```
