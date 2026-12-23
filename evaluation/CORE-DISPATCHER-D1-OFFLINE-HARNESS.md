# Offline Core Dispatcher durability harness

**Status: offline evaluation only.** This harness uses Node's built-in SQLite implementation to exercise operation identity, immutable binding digests, intent persistence, claim fencing and lost-ack recovery. It is not Cloudflare D1, a production adapter, a migration, or authorization to wire a Worker route.

## What it checks

- A trusted helper derives a versioned HMAC-SHA-256 operation key from the pre-reservation identity (owner/workspace/task/step/action/revision/admission/approval); client `requestId` remains correlation metadata. The full immutable binding digest is calculated after reservation and includes reservation reference/amount. Retries of the same operation identity derive the same key even if the correlation ID changes.
- The versioned key derives from pre-reservation identity; the full SHA-256 binding digest then pins owner/workspace/task/step/action/revision/admission/approval plus reservation reference and amount. Key version material must remain resolvable throughout the retry/reconciliation retention window.
- Same key + same digest is idempotent; same key + different digest fails closed.
- Intent is bound to the operation digest and an ephemeral per-attempt token.
- Claim requires the exact intent, digest, token, and current task revision.
- Lost intent/claim acknowledgements are fenced as uncertain; a later claim/replay is denied.
- Stale revisions and wrong attempt tokens cannot claim.

## Important limitation

SQLite transaction behavior here is a local semantic rehearsal only. It does not prove D1 batch atomicity, Cloudflare Workerd behavior, cross-isolate concurrency, session reauthorization, provider execution safety, reservation/settlement correctness, or production readiness. The HMAC secret and ephemeral attempt token are simulation inputs for a future trusted route/adapter contract; they are not wired into PR #829's kernel or Worker route. A separate D1-specific implementation and disposable D1/Workerd concurrency/failure-injection suite remain mandatory.

Run with Node 22+:

```sh
node --test evaluation/core-dispatcher-d1-offline-harness.test.js
```
