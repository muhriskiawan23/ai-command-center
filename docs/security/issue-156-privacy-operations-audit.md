# Issue #156 — privacy and operations audit register (engineering review)

> **Founder policy revision — 2026-12-12 WIB:** See [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606), [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) and [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520#issuecomment-7637314638). Blanket internal independent human security/privacy review and independent billing/finance attestation are **NOT REQUIRED BY INTERNAL POLICY — NOT INDEPENDENTLY ATTESTED**. Rp0 reviewer budget; recruitment stopped. Historical human-review requirements below are superseded only as to reviewer identity/attestation. All technical controls, independently verifiable provider-origin evidence, applicable external audit/legal/contractual obligations, residual-risk acceptance, G10 and exact-candidate founder approval remain mandatory. This does not mark any technical gate PASS or authorize deployment, paid calls, or commercial activation.


Date of original audit: 2026-11-12. Scope: repository schema, source-level documentation, read-only Cloudflare audit contract, and Railway deployment metadata. **This is not an independent privacy signoff, a live D1 audit, or authorization to expand URL Reader.**

## Current production status — 2026-12-19

The owner-directed Tavily URL Reader remains active on Worker v762 at 100% traffic, with an 8-URL/day application limit. This is a verified configuration fact, not a security or privacy certification. The active application Worker has an `EGRESS_PROXY_TOKEN` secret binding but no `EGRESS_PROXY` VPC Service binding; the existing Tavily Extract path is therefore not proven to use the pinned egress adapter. Preserve the existing Reader and do not execute the shutdown path. Do not expand usage or claim DNS-pinned transport until hosted peer-IP/TLS evidence and provider-side SSRF/privacy assurances exist. No user content, secret values, production D1 rows, or provider requests were accessed for this status update.

## Data inventory and verified code facts

| Data | Source / deletion boundary | Risk / remaining evidence |
| --- | --- | --- |
| Users and sessions | `migrations/0001_auth_and_chat.sql`; sessions reference users `ON DELETE CASCADE` | Session expiry exists; enforcement and account deletion endpoint require live/synthetic validation |
| Conversations and messages | `migrations/0001_auth_and_chat.sql`; messages contain full `content`, cascade with conversation/user | Original chat text may contain full URLs, query strings, secrets; no automatic retention period established |
| Source citations | `migrations/0008_message_link_sources.sql`, `src/index.js` | Newly stored link metadata strips query/fragment; historical rows and URLs inside original messages are **not** redacted |
| Explicit memory | `migrations/0003_user_memory.sql`, `src/memory.js` | Opt-in, separate deletion; deleting one conversation does not remove independent memories |
| Feedback | `migrations/0007_answer_feedback.sql` | Cascades on user, conversation and message; verify with disposable D1 fixture |
| Public API keys | `migrations/0009_public_api_keys.sql` | Stores hashes, origins, limits, revocation timestamp; verify scope, expiry, rotation and account deletion |
| GitHub OAuth connections | `migrations/0010_github_connections.sql` | Stores encrypted access/refresh tokens; verify key custody, revocation, deletion and encryption key rotation |
| Provider usage counters | `migrations/0011_search_provider_usage.sql` | Aggregate counters with provider/day, no per-user query; document counter retention |
| User exports | `public/app.js` export and print helpers | Downloaded/printed copies cannot be remotely deleted |
| Hosted proxy | `tools/egress-proxy/pinned-transport.js` | Source-level in-memory handling; hosting-provider logs, network traces and backups not audited |

## Retention and deletion: unresolved controls

1. Define explicit retention periods for chat, memory, citations, sessions, API key metadata, GitHub OAuth state, feedback, telemetry, provider logs, GitHub Actions artifacts and Railway request/network/DNS logs. **No default period is asserted here.**
2. Verify per-user and per-conversation deletion using disposable synthetic D1 with foreign keys enabled. Distinguish deletion of live rows from backup/restore retention, provider-side copies, browser downloads and exported files.
3. Inventory D1 backup/restore and recovery retention from the actual Cloudflare account; obtain evidence of deletion lifecycle and recovery access. Do not query production user content.
4. Verify provider subprocessors and data residency for Cloudflare Workers/D1/AI, Railway region, external search/model providers and GitHub Actions. Railway deployment metadata currently shows region `iad`; region alone does not establish legal jurisdiction or privacy approval.

## Secrets and access: unresolved controls

- Keep Cloudflare deployment token separate from `CLOUDFLARE_AUDIT_API_TOKEN` read-only scope. Confirm exact least-privilege policies, authorized maintainers, secret access audit, and rotation dates without revealing values.
- Confirm `EGRESS_PROXY_TOKEN` exists in Railway, but do not copy it into logs, issue comments, CI outputs or chat. Positive hosted proof requires a controlled secret handoff and explicit Gate A/C decisions.
- Review GitHub OAuth token encryption key custody, rotation and incident revocation; API key hashes and per-origin restrictions; session invalidation; GitHub branch protection and deploy approvals.
- Do not automatically rotate production secrets without a tested rollback and owner-approved maintenance window.

## Cost and reliability: decision pending

- Document Railway service billing plan, resource usage, outbound traffic and monthly spending ceiling. No zero-cost claim is made from a deployment SUCCESS status.
- Document Cloudflare Workers/D1/AI, Gateway/VPC, external search/model costs, alert thresholds, rate limiting and quota exhaustion.
- Confirm egress service is not a public unauthenticated open proxy; plan outage behavior as **fail closed**, never direct Worker fetch fallback.

## Incident-response and operational runbook (proposal, not signoff)

**Decision authority:** The founder/production owner is the incident commander and sole authority for changing the owner-directed production Reader state. No alternate approver is designated in this register. CI maintainers and release operators must not independently disable, re-enable, or replace the active Reader configuration.

1. **Detect and declare:** Record the incident identifier, UTC/WIB timestamps, observed symptom, affected Worker version, evidence source and incident commander. Monitor authorization failures, unexpected egress destinations, DNS/TLS rejection, proxy error rates and cost anomalies without logging user URLs, request bodies, credentials or retrieved content.
2. **Preserve by default:** Freeze unrelated releases, configuration changes, quota changes and new transport activation. Keep the known owner-directed Reader version/configuration as the compatibility baseline. Do not deploy the repository's `wrangler.jsonc` OFF baseline as an ordinary release; it is not a verified replacement for the active production configuration.
3. **Emergency stop — explicit incident exception:** If the incident commander determines that continued URL submission creates an active or imminent security, privacy or uncontrolled-cost risk, obtain and record the founder's explicit emergency-stop authorization. An authorized Cloudflare operator then applies the existing `URL_READER_ENABLED=false` control to the active Worker through the approved Cloudflare release/configuration path; do not rotate or expose secrets, change quotas, alter D1, or disable unrelated BOR AI routes as a substitute. Record the exact deployed version/configuration and timestamp. If the existing control cannot be applied and verified safely, stop and escalate to the founder; do not improvise a broader Worker shutdown.
4. **Verify containment:** Using an approved synthetic request only, confirm URL Reader returns its disabled behavior and that no Tavily extraction request is issued. Confirm unrelated chat/API health separately. Capture sanitized status/version evidence; never use customer URLs or content for the check. If verification fails, keep the incident declared and escalate; do not claim containment.
5. **Assess and recover:** Determine exposure window, affected data categories, providers, backup copies and applicable notification obligations. Re-enable only after the incident commander records explicit restoration approval, the cause is contained, the exact restoration candidate is verified, and its Reader-preserving configuration and rollback are reviewed. Restore only the approved prior operating state; no new transport, binding, quota or capability may be introduced under this exception.
6. **Close:** Record the decision maker, operator, timestamps, evidence, user/provider notification decisions, residual risks and follow-up owner. Preserve sanitized evidence under the applicable retention policy.

This is a documented emergency procedure, not evidence that the emergency control has been exercised or independently tested. No production action is authorized by this document.

## Gate decisions

- **Gate A (infrastructure/operations): OPEN.** Provider, region/jurisdiction, monthly ceiling, private network/authentication, rotation, incident owner and rollback still need evidence and an explicit operating decision. No additional paid infrastructure is authorized.
- **Gate B (hosted security): OPEN.** CI and synthetic local/DNS-only tests do not prove the origin socket's observed peer IP or live TLS identity.
- **Gate C (privacy): OPEN.** Retention, backups, provider subprocessors/region, deletion, disclosure and data-flow evidence remain unresolved. Internal independent human review is not required by the 2026-12-12 founder policy, and no independent attestation is claimed; applicable external obligations still apply.
- **Gate D (existing production preservation vs. new release): OPEN / NO-GO FOR CHANGE.** The founder's explicit preservation decision governs the currently active Worker v762 and its existing 8-URL/day application cap. The generic instruction in `docs/security/issue-156-production-release-gates.md` to keep URL Reader disabled is superseded **only for preserving that already-active production state**; it does not authorize enabling a new environment, deploying the repository's OFF baseline over the active Worker, or treating the Reader as security-certified. Any new transport, binding change, quota increase, or production release remains NO-GO until exact-candidate verification and explicit founder approval. The emergency stop in this runbook is a separate, explicitly authorized incident exception. Keep Issue #156 OPEN.

Reference: `docs/security/issue-156-production-release-gates.md`, `docs/security/issue-156-review-evidence.md`, `docs/security/issue-156-privacy-preliminary-review.md`.
