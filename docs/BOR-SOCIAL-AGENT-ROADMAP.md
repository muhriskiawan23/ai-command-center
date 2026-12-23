# BOR Social Agent — Product Roadmap

**Product direction:** Owner-only Autonomous TikTok Operator for BOR AI.  
**Repository:** `muhriskiawan23/ai-command-center`  
**Primary public channel:** TikTok account `@getborai`  
**Access model:** Private internal capability; only the BOR AI owner may configure, command, approve, pause, and revoke it. It is not a public/customer-facing feature.

## Product vision

BOR Social Agent is an internal AI operator that runs the public BOR AI TikTok presence. The Social Agent itself remains private to the owner; the TikTok account and its content are public. The objective is to automate the end-to-end content operation—not merely generate drafts—including research, creative production, publishing, promotion, permitted audience interaction, analytics, and iterative optimization.

It must remain an additive capability and must not replace or alter BOR AI's primary chat/product experience, identity, model gateway, billing, or production routing.

## Target operating capabilities

1. **Trend and audience research** — discover relevant topics, trends, audience questions, and competitor/public signals using permitted sources; retain source provenance and timestamps.
2. **Content strategy** — define positioning, campaign objectives, content pillars, content calendar, and measurable experiments for promoting BOR AI.
3. **Automated creative production** — generate concepts, scripts, storyboards, visuals, voice/audio, subtitles, edits, and rendered vertical videos using approved providers and bounded budgets.
4. **Metadata generation** — produce captions, calls to action, hashtags, titles, and platform-compliant descriptions.
5. **TikTok account connection** — official TikTok OAuth/Login Kit, owner-authorized scopes, encrypted server-side token storage, refresh-token rotation, revocation, and account ownership checks.
6. **Publishing workflow** — upload video drafts first; add scheduling and public publishing only through officially supported and approved API capabilities. Enforce per-item approval until the owner explicitly enables a narrowly scoped automation policy.
7. **Community operations** — monitor and respond to comments or other interactions only where official API access and platform policy permit; use moderation, rate limits, escalation rules, and an audit trail. Do not automate likes, follows, DMs, or other actions unless separately verified as permitted and explicitly approved.
8. **Analytics and optimization** — retrieve authorized performance metrics, evaluate content outcomes, and use evidence to improve future topics, creative, and publishing cadence.
9. **Owner control plane** — provide a private dashboard/command interface for status, budgets, approvals, activity logs, pause/kill switch, token revocation, and policy configuration.

## Delivery phases and acceptance gates

### Phase 0 — Scope, threat model, and owner-only boundary
- [ ] Document owner identity and authorization source; deny all non-owner access by default.
- [x] Add a fail-closed owner authorization primitive that requires an explicit server-side owner ID and authenticated session principal.
- [ ] Wire the owner guard into every future route, task, artifact, account connection, and analytics query.
- [ ] Define secrets handling, data classification, retention, deletion, audit events, and emergency stop.
- [ ] Define provider allowlist, cost ceilings, quotas, and fallback behavior.
- [ ] Keep all capabilities default-off; no production side effects.

**Gate:** security design reviewed; negative authorization tests prove non-owner access is denied on every reachable entry point.

### Phase 1 — Social Agent core and deterministic planning
- [x] Versioned campaign brief, draft, and proposal-only calendar contracts.
- [x] Deterministic planning proposal and content-pillar contracts.
- [x] Evidence-grounded trend/content-idea contracts with provenance and untrusted-input boundary.
- [x] Owner/workspace/session-fenced draft persistence candidate with explicit consent, immutable revisions, idempotency, retention, and audit receipts.
- [ ] Complete exact-SHA unit, integration, authorization, injection, and idempotency test review.

**Gate:** all required tests pass on the exact PR commit; owner-only guard is wired before any runtime route is registered.

### Phase 2 — Research and content intelligence
- [ ] Add source-grounded trend discovery and audience research.
- [ ] Add competitor/public-content analysis only from permitted sources.
- [ ] Store source URL, retrieval time, and evidence; distinguish observed facts from generated hypotheses.
- [ ] Add content strategy, campaign planning, and measurable experiments.

**Gate:** freshness, provenance, source-policy, and untrusted-data tests pass; no fabricated trend claims.

### Phase 3 — Video and creative production engine
- [ ] Implement script and storyboard generation.
- [ ] Integrate approved image, video, voice, music/audio, subtitle, and rendering providers.
- [ ] Support vertical-video output, duration/format validation, captions, branding, and quality checks.
- [ ] Add cost estimation, budget admission, quotas, retries, and artifact retention/deletion.

**Gate:** reproducible sample videos pass technical and brand-quality checks; provider costs remain within owner-configured limits. No paid provider is activated without explicit approval.

### Phase 4 — Official TikTok connection and draft upload
- [ ] Register/verify BOR AI application in TikTok Developer Portal.
- [ ] Configure Login Kit and only the approved minimum scopes.
- [ ] Implement OAuth callback, state/CSRF protection, encrypted token storage, refresh rotation, revocation, and account identity verification.
- [ ] Implement Content Posting API upload-to-inbox draft workflow using the official API.
- [ ] Show connection status and upload receipts in the owner control plane.

**Gate:** owner completes OAuth; security tests pass; a test draft is delivered to the correct account inbox. No credentials in chat, source code, logs, or PR artifacts.

### Phase 5 — Publishing automation
- [ ] Verify current TikTok API product eligibility, app audit status, scopes, and publishing restrictions.
- [ ] Add scheduling/publishing only when officially available and approved for this app.
- [ ] Start with explicit per-video owner approval; introduce opt-in auto-publishing only after policy, safety, brand, and reliability gates pass.
- [ ] Add idempotency, duplicate prevention, rate limits, cancellation, retry policy, and complete audit receipts.

**Gate:** successful end-to-end tests on a controlled account; owner explicitly approves activation. Never claim public publishing is available before TikTok grants the required access.

### Phase 6 — Permitted community management
- [ ] Verify official API availability and permissions for each interaction type.
- [ ] Add comment triage, safe response drafting, moderation, escalation, and owner override.
- [ ] Automate only interactions explicitly allowed by TikTok policy and approved by the owner.
- [ ] Keep prohibited or unsupported actions disabled.

**Gate:** policy review, abuse tests, rate-limit tests, and owner approval.

### Phase 7 — Analytics, learning, and controlled autonomy
- [ ] Integrate authorized analytics and performance reporting.
- [ ] Evaluate reach, watch time, engagement, conversions, and other metrics actually exposed by TikTok.
- [ ] Use measured outcomes to update content hypotheses and experiments.
- [ ] Add bounded autonomous planning with spend limits, rate limits, auditability, rollback, and kill switch.

**Gate:** metric provenance verified; autonomy remains within owner-approved policies and budget.

### Phase 8 — Production readiness
- [ ] Full regression, E2E, security, privacy, resilience, backup/restore, retention/deletion, and cost audits.
- [ ] Review TikTok developer terms, scopes, app audit, and operational runbooks.
- [ ] Verify monitoring, alerting, incident response, token revocation, and emergency stop.
- [ ] Complete production readiness review and obtain explicit owner authorization.

**Gate:** no deployment or external account action until all required gates pass and the owner approves.

## Non-negotiable constraints

- Social Agent is owner-only, never exposed as a public/customer-facing BOR AI feature.
- `@getborai` is the public account operated by the private agent.
- Use official TikTok APIs and comply with scopes, review/audit requirements, rate limits, and platform policies.
- Do not bypass platform restrictions through browser automation or unofficial endpoints.
- Do not store TikTok secrets or tokens in source control, chat, logs, or client-side storage.
- Do not enable paid inference/media providers, commercial payment flows, or unbounded spend without explicit owner approval.
- No direct changes to `main`; develop through dedicated branches and draft PRs.
- No production deployment, account linking, publishing, or public engagement without the relevant tests, permission, and explicit owner approval.
- Report implementation status honestly: documented/planned is not implemented; code merged is not deployed; draft upload is not public publishing.

## Current baseline and tracking

- MVP foundation: [docs/BOR-SOCIAL-AGENT-MVP.md](./BOR-SOCIAL-AGENT-MVP.md).
- Detailed architecture: [docs/BOR-SOCIAL-AGENT-AUTONOMOUS-TIKTOK.md](./BOR-SOCIAL-AGENT-AUTONOMOUS-TIKTOK.md).
- TikTok integration tracker: [Issue/PR #818](https://github.com/muhriskiawan23/ai-command-center/pull/818).
- Existing core PR: [PR #803](https://github.com/muhriskiawan23/ai-command-center/pull/803).
- The checkboxes describe code present in this candidate branch, not production deployment. Every phase remains subject to its acceptance gate.
