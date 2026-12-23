# BOR Social Agent — MVP Scope and Engineering Status

**Status:** source-only MVP foundation is present on `main`; not production-enabled.
**Last reconciled:** 2026-12-23.
**Tracker:** #802
**Product boundary:** BOR Social Agent is an additive capability. It must not replace, fork, or alter BOR AI's primary chat/product experience, shared identity, model gateway, billing, or production routing.

## Implemented in this branch

- Versioned v1 campaign brief, draft and proposal-only calendar contracts with bounded fields, immutable output, platform validation, mandatory owner review and explicit non-publishable state.
- Trend-evidence and content-idea contracts with HTTPS provenance, observation timestamps, evidence references and an untrusted-source boundary.
- Deterministic content-planning proposal and read-only capability registry that reuses BOR Core task-plan/registry contracts without granting dispatch, provider spend, scheduling or publishing.
- Canonical owner guard and owner/workspace/session-fenced D1 draft store supporting explicit consent/revocation, durable revisions, request idempotency, audit events, retention and purge behavior.
- Evaluation-only schema plus isolated native local Workerd/D1 harness; focused tests cover owner denial, cross-workspace/session isolation, idempotency, stale revisions, revocation, retention, prompt-injection inertness and integrity.

## Explicitly not implemented

- No production HTTP route, cron registration, capability activation, or live model/provider dispatch; the planning and persistence modules are not wired into the production request lifecycle.
- No social account linking, OAuth scopes, platform credentials, TikTok API client, or outbound network calls.
- No upload-to-inbox, Direct Post, live publishing, live scheduling, analytics, comment replies, likes, follows, DMs or other outbound engagement.
- No generated image/voice/video pipeline or claim that BOR AI can autonomously produce and publish TikTok videos end-to-end.
- No production D1 migration or production writes; `evaluation/social-draft-schema.sql` is only for isolated local proof.
- No claim that TikTok API access or scopes are approved. Platform labels in contracts are planning metadata, not proof of integration.

## Required next implementation sequence

1. **Production wiring review:** route registration, owner-only dashboard and request-bound Core identity integration remain unimplemented; design and test them without exposing customer-facing navigation or altering the primary chat experience.
2. **Research/provider integration:** verify official source/API terms and reuse BOR Core provider admission, consent, budget and quota controls. Treat retrieved social content as untrusted; no unsupported live trend claims.
3. **TikTok connection and upload:** complete official Login Kit OAuth, encrypted token lifecycle, scope checks and upload-to-inbox only after TikTok app permissions and founder approval. Direct Post remains separately gated.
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

The current `main` contains a tested source-only planning and owner-scoped draft persistence foundation, but no production route/cron registration and no TikTok connection or publishing. It is not the complete autonomous operator and is not production-ready. Passing unit and isolated local D1 tests does not establish TikTok API access, hosted security, production data migration, or end-to-end publishing readiness.
