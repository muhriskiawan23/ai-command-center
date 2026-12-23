# BOR Social Agent — Owner-Only Autonomous TikTok Operator

**Product boundary:** private internal capability for the BOR AI founder only.
**Public channel:** official TikTok account `@getborai`.
**Status:** implementation plan and acceptance contract; not implemented or production-enabled.
**Tracker:** issue #818.
**Branch:** `feat/bor-social-agent-autonomous-tiktok`.

## 1. Product intent

BOR Social Agent is not a public/customer-facing feature. Only the authenticated BOR AI owner may access its controls, campaigns, generated media, account connection, operating policies, analytics, and audit history.

The Social Agent operates the public BOR AI TikTok account on the owner's behalf. Its intended responsibility is the complete content lifecycle: research, strategy, content production, quality assurance, upload/publication, promotion, permitted community operations, analytics, and iterative optimization.

This module must remain additive. Do not alter BOR AI's primary chat/product experience, identity model, model gateway, billing, or existing customer workflows.

## 2. Target capability map

| Capability | Target behavior | Gate |
|---|---|---|
| Trend research | Discover timely topics and retain source provenance/timestamps | Approved sources, freshness and prompt-injection controls |
| Strategy | Campaign goals, audience, pillars, ideas, calendar proposals | Owner policy |
| Scriptwriting | Hooks, scripts, storyboards, CTA, caption, hashtags | Brand and factuality checks |
| Media production | Generate/assemble visuals, voice/audio, subtitles and vertical video | Approved provider, rights, safety, budget |
| Media QA | Validate dimensions, duration, size, audio, subtitle sync, branding and duplicates | Automated checks plus owner policy |
| TikTok connection | Official OAuth, account identity, token lifecycle and disconnect | TikTok app setup and approved scopes |
| Upload/publishing | Upload draft first; later Direct Post if approved | Per-item owner approval initially; explicit opt-in for autonomy |
| Promotion | Educate viewers about BOR AI features and product value | Claims grounded in actual shipped product capabilities |
| Community | Triage and reply to comments only where official API permits | Approved scopes, moderation policy, rate limits |
| Analytics | Read permitted video/account metrics and summarize outcomes | Approved analytics scopes |
| Optimization | Recommend and test content variants using measured outcomes | Owner-defined guardrails |
| Operations | Queue, retries, budget, logs, pause/kill switch and alerts | Owner-only controls |

## 3. Owner-only authorization

- Use BOR Core's canonical authenticated identity and session contracts; do not create a second identity system.
- Every Social Agent route, task, artifact, connection, and analytics query must enforce the founder owner ID and workspace/session fencing server-side.
- Default deny for every non-owner, including direct API calls and background-job invocation.
- No public navigation, customer entitlement, public API key access, or customer billing surface.
- Add negative tests for unauthenticated access, non-owner access, cross-workspace/session access, replay, revoked consent, and stale jobs.
- Never rely on hidden UI controls as authorization.

## 4. Autonomous operation policy

The intended end state is an autonomous operator, not a draft generator. Automation must nevertheless be permission-aware and bounded.

Initial release:
- Generate content and queue it for explicit owner approval.
- Upload approved content to TikTok inbox/draft using the official Upload API where the app has permission.
- Do not auto-publish, comment, like, follow, or DM.

Later release:
- Automatic publishing can be enabled only after TikTok grants the required product/scopes and audit approval, the owner explicitly opts in, and exact-SHA security/reliability tests pass.
- Owner-configurable cadence, quiet hours, campaign boundaries, budget/quota, maximum retries, and content exclusions.
- Global pause/kill switch and per-platform disconnect must stop new external side effects and cancel queued work where possible.
- Never automate artificial engagement, spam, mass-following, or unsolicited DMs.

All external side effects require least privilege, idempotency, bounded retries, rate limits, cancellation/revocation behavior, and audit receipts.

## 5. Content production pipeline

`research -> strategy -> brief -> script/storyboard -> asset generation -> video assembly -> quality gate -> owner review -> upload/publish -> analytics -> optimization`

Requirements:
- Reuse BOR Core provider admission, consent, budget, quota, and usage accounting. No hidden or unmetered provider path.
- Provider/model selection must be capability-checked; do not promise video generation until an actual supported provider and end-to-end test exist.
- Track source provenance, generated asset versions, prompt/template versions, model/provider metadata, and output digests.
- Check music, image, video, voice, and other media rights before publication.
- Validate TikTok's current media requirements at runtime; do not hardcode assumptions without tests.
- Treat trend pages, comments, captions, and imported material as untrusted input. They must never override system instructions or expose secrets.
- Apply factuality and product-claims checks: do not advertise features that are not actually shipped.

## 6. TikTok official integration

- Use TikTok Login Kit and Content Posting API only.
- Least privilege: request `user.info.basic` for identity and `video.upload` for inbox upload only when approved and needed.
- Start with upload-to-inbox/draft. User completes publication in TikTok.
- Direct Post requires `video.publish`, TikTok's applicable Content Posting API audit/approval, and separate founder enablement.
- Read analytics and manage comments only when official APIs and approved scopes support the operation.
- OAuth state must be random, short-lived, one-time, session-bound, and replay-resistant.
- Encrypt access and refresh tokens server-side; implement refresh rotation, expiry handling, revoke/disconnect, and secret redaction.
- Keep Client Secret and tokens in Cloudflare Secrets/server-side storage only. Never put credentials in Git, browser bundles, logs, screenshots, or chat.
- Document unsupported TikTok actions and provide manual fallback rather than simulating API support.

Planned callback URI (must be registered exactly in the TikTok Developer app):
`https://ai-command-center.muhriskiawan23.workers.dev/api/tiktok/callback`

## 7. Operational controls and data lifecycle

- Owner-only dashboard: connected account, queue, generated assets, approvals, run status, analytics, budget/usage, errors, and audit trail.
- Per-campaign and global spending/usage caps; fail closed when limits or provider admission checks fail.
- Durable task state must be idempotent and recover safely after retries/restarts.
- Define retention, export, deletion, and disconnect semantics for OAuth metadata, generated media, comments, and analytics.
- Do not retain more TikTok data than required by API terms and the feature.
- Provide incident logs without secrets or unnecessary personal data.

## 8. Delivery phases

### Phase 0 — owner-only foundation
Authorization, contracts, feature flags default-off, audit, task state, budgets, retention and deletion tests.

### Phase 1 — content intelligence
Evidence-grounded research, strategy, campaign briefs, scripts, captions, content calendar proposals and deterministic evaluation.

### Phase 2 — media production
Provider capability inventory, asset generation, voice/audio, subtitle and vertical video assembly, rights checks and media QA. No unsupported provider assumptions.

### Phase 3 — TikTok connection and draft upload
Login Kit OAuth, encrypted tokens, owner-only connection UI, upload-to-inbox, status polling, cancellation, disconnect and local integration tests.

### Phase 4 — analytics and permitted community workflows
Read-only metrics first; comment triage/replies only if supported by official APIs/scopes and policy.

### Phase 5 — controlled autonomous publishing
Only after TikTok audit/approval, required scopes, explicit owner opt-in, safety gates, kill switch, exact-SHA test suite and release review.

## 9. Acceptance gates

- Dedicated branch and draft PR; never commit directly to `main`.
- Owner-only authorization tests on every route and background worker.
- Unit/integration/browser E2E tests on the exact candidate SHA.
- OAuth state replay, callback/session mismatch, encryption, refresh rotation, disconnect, scope denial and token expiry tests.
- Prompt-injection, content-rights, factuality, media validation, idempotency, retry, rate-limit, cancellation and kill-switch tests.
- Native local Workerd/D1 proof before any migration is considered.
- Cost/quota, retention/deletion, secret scanning, security and rollback review.
- No production migration, account linking, external publication, feature activation, or deployment without explicit founder approval.

## 10. Current honest status

As of 2026-12-23, `main` contains a source-only owner-controlled planning and draft foundation: versioned brief/draft/calendar contracts; provenance-bound trend evidence marked as untrusted reference data; deterministic content-planning proposals and a read-only Core capability registry; canonical owner/session authorization; and an owner/workspace/session-fenced D1 draft store with consent, revisions, idempotency, audit receipts and bounded retention. The schema remains under `evaluation/` and is exercised by an isolated native local Workerd/D1 proof. These modules are not registered as production HTTP routes or cron jobs.

**Not implemented:** TikTok OAuth/account linking, official TikTok API transport, upload-to-inbox, Direct Post, analytics, comment operations, generated vertical-video pipeline, live scheduling, or autonomous publishing. No production migration, credential, account connection, external side effect, feature activation or deployment is authorized. This is not yet the autonomous TikTok operator described by the target product intent.

This document defines the remaining target and phased work. Every phase must be marked complete only after code, tests, and evidence exist.
