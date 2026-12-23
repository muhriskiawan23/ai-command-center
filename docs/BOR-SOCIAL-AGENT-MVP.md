# BOR Social Agent — MVP Scope and Engineering Status

**Status:** source-only MVP candidate; not production-enabled.
**Branch:** `feat/bor-social-agent-core-mvp`
**Tracker:** #802
**Product boundary:** BOR Social Agent is an additive capability. It must not replace, fork, or alter BOR AI's primary chat/product experience, shared identity, model gateway, billing, or production routing.

## Implemented in this branch

- Versioned v1 campaign brief contract with bounded text, enumerated content types/platforms, unique platform selection, and immutable output.
- Draft contract with platform-specific variants limited to platforms selected in the brief, bounded caption/CTA text, hashtag validation, and mandatory owner review.
- Content-calendar proposal contract with bounded entries, unique IDs, strict ISO calendar-date validation, and explicit `scheduled: false` / `published: false` state.
- Unit tests covering normal creation, invalid/duplicate platforms, invalid draft/variants/hashtags, and proposal-only calendar behavior.

## Explicitly not implemented

- No trend discovery, social listening, live platform analytics, or claim of real-time data.
- No social account linking, OAuth scopes, platform credentials, API clients, or outbound network calls.
- No publishing, scheduling, likes, comments, follows, DMs, or other outbound engagement.
- No durable database records, revisions, owner/workspace/session authorization adapter, retention/deletion lifecycle, or audit receipt integration.
- No route, cron, capability activation, feature-flag change, production migration, deployment, paid model call, or production write.
- No assertion that any platform is supported. Platform names in the contract are content-target labels only.

## Required next implementation sequence

1. **Contract hardening:** strict schema and size limits, malformed/untrusted input tests, deterministic normalization, and explicit prompt-injection/data-source boundaries for future research inputs.
2. **Planning pipeline:** brief -> content pillars -> post ideas -> platform-specific draft -> owner review checklist. Keep it deterministic/pure at first; model-backed generation must reuse BOR Core policy, consent, and budget admission rather than creating a separate provider path.
3. **Authorization and persistence design:** owner/workspace/session fencing, idempotency, revision history, bounded storage, retention/deletion, and audit provenance. Reuse canonical BOR Core identity, artifact, and task-state contracts; do not create a second identity or task ledger.
4. **Research and analytics adapters:** read-only first; verify each platform's official API availability, scopes, rate limits, data rights, and policy requirements before claiming support or connecting accounts. Treat retrieved posts/comments as untrusted input.
5. **Calendar integration:** proposal-only until explicit owner approval and a separate automation/security review. Never repurpose the generic scheduler as a publisher.
6. **Publishing:** out of MVP. Any future outbound side effect requires separate founder approval, exact-scope consent, explicit per-item review, idempotency, revocation/cancellation, audit evidence, and security review.

## Acceptance gates

- Dedicated branch and draft PR; never edit `main` directly.
- Targeted unit tests and full repository unit/browser regression on the exact candidate SHA.
- Authorization negative tests, prompt-injection tests, duplicate/idempotency tests, revocation/cancellation tests, and retention/deletion tests before persistence or integrations.
- Native local D1 proof and reviewed migration plan before any schema is considered for deployment.
- Default-off behavior and no production behavior changes.
- No merge or deployment without explicit founder approval.

## Current honest status

The branch contains a small, pure, non-publishing contract prototype. It is not yet a complete Social Agent, not connected to BOR AI runtime, and not production-ready. Passing its current unit tests alone would not establish platform integration, persistence safety, or production readiness.
