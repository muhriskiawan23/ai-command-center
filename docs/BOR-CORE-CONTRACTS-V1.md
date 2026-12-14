# BOR-004 — Unified Context & Capability Contracts (draft V1)

Status: isolated scaffolding; not authorized runtime or a deployed feature. Baseline a7bf19904ad4b575659ef14f6d9609fec1ba5757. Related tracker #520. Extends existing docs/ADAPTIVE-MULTI-MODEL-GATEWAY.md and docs/PLUGIN-CAPABILITY-AUDIT.md.

## Existing ownership
| Area | Existing authoritative component | Integration boundary |
|---|---|---|
| Identity | src/index.js getSession, guest-session.js | derive principal server-side, not from model/browser |
| Chat | src/index.js handleWorkerRequest, runAgent | preserve request idempotency, ownership and response semantics |
| Research | research.js, search-tier-router.js, web-search-v2.js | normalized results and citations; existing quotas remain |
| Memory | memory.js | opt-in user scope; future project scope separate |
| Tools | plugin-runtime.js, github-oauth.js | preserve connection/revocation checks on every invocation |
| Money | daily-limits.js, provider-budget-pools.js, credit-metering.js | atomic reservation and measured receipts remain authoritative |
| Streaming | chat-search-progress.js | preserve cancellation and existing SSE contract |
| Jobs | image-jobs.js | future persistent task adapter, not a replacement yet |

## V1 implemented scope
src/core/contracts.js is a pure shape validator, no imports into runtime. Context carries version, server-derived principal, channel, request/workspace/task IDs, deadline, integer micro-USD ceiling and step ceiling. No credentials, content or role claims. Guest scope stays nonpersistent. Draft limits: 64 steps, five-minute per-context deadline; future durable jobs create separate bounded contexts at checkpoint. Descriptor carries stable key, data class, effect, permission, schema IDs and maximum cost. Non-read effects always require approval. A valid descriptor does not prove actual authorization, schema validity, cost reservation, available provider or capability.

## Follow-up gates
1. Complete BOR-001/002/003: verify actual deployment inventory, baseline regressions, current Forge bridge and migration constraints. The present work is a provisional contract spike, not completion of these dependencies.
2. Define authenticated server-only adapters and workspace membership checks, schema registry and strict argument/result validation. Prevent caller-supplied principal, grants, budgets, data classes and deadlines.
3. Enforce live policy and revocation, atomic budget admission, idempotency bound to principal+operation+payload digest, cancellation and explicit approval receipt bound to target/version. Do not retry ambiguous side effects.
4. Add normalized result/receipt and event versioning, provenance, bounded output and sensitive-data redaction. External outputs untrusted. Persistent state/outbox before async consumers.
5. Build synthetic registry adapter and verify negative cases (cross-user, expired approval, duplicate action, budget failure, revoked grant, unavailable provider). Then integrate existing read-only tools incrementally in isolated staging.
6. Forge bridge separately binds task/run/repo/base/diff digest and approval; no unrestricted execution or production write access.

No migration, provider, billing, routing, feature enablement, or deployment changes. This contract is not an authorization system or live orchestrator. Review all provisional IDs/limits before integration.
