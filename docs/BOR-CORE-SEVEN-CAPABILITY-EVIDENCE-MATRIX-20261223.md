# BOR Core — current runtime evidence matrix

**Snapshot:** 2026-12-23  
**Repository:** `muhriskiawan23/ai-command-center`  
**Reviewed source:** `9fe1938b80fc6b0513e4ef503f661c000d8da172`  
**Decision:** **NOT ACCEPTED AS A COMPLETE SEVEN-CAPABILITY RUNTIME**

This document separates source presence, offline tests, route wiring, feature activation, hosted proof and production deployment. A module or green unit test is not proof that a customer-facing capability is active or that seven capabilities share one live orchestration runtime.

**Scope qualification:** the repository and retrieved prior acceptance records refer to “seven capabilities” but do not provide an authoritative, founder-approved enumeration of those seven names. The rows below are a **working grouping of major Core code paths** (Chat, Research, Memory, Automations, Agent, Forge and Studio), not a claim that these are the canonical seven. Multi-agent Chat is a separate existing chat orchestration/quota path and must not be conflated with the durable OpenAI Agent lifecycle. The exact canonical seven-name list must be reconciled against the original founder-approved capability register before a final 7/7 sign-off.

## Executive result

The repository contains substantial implementation for Chat, Research, personal Memory, Automations, Agent, Forge and Studio. However, the current evidence does **not** establish seven end-to-end live capabilities under one BOR Core dispatcher.

The central distinction is explicit in source:

- `src/core/contracts.js` describes itself as pure versioned contract scaffolding: no runtime wiring, authorization, persistence, provider dispatch or ledger mutation.
- `src/core/registry.js` describes itself as metadata-only: no dispatch, grant or provider calls.
- `src/core/task-state.js` describes an in-memory lifecycle prototype; task readiness is not execution authorization.
- `src/core/task-view.js` and `src/core/task-journal-route.js` expose read-only task projections/details, not a generic dispatch API.
- `tests/core-seven-capability-workflow.test.mjs` explicitly says no model, connector or scheduled action is executed. It uses synthetic reads and pauses Forge for approval.

Therefore the 7-capability offline workflow is useful orchestration-contract evidence, but it is not hosted or customer-facing execution proof.

## Major Core surfaces — working grouping, not canonical seven-name list

| Capability | Current source evidence | Runtime / activation evidence | Acceptance |
|---|---|---|---|
| **Chat** | Main `/api/chat` route, provider failover/budget wrappers, durable admission and chat persistence paths in `src/index.js`. | Existing production Worker serves Chat, but active version 769 is deployed from `73892b58f7593345f0068d36f48ecd717a478129`, older than this reviewed main. Latest main CI is not a production deployment. | **Implemented; current-main production parity not proven.** |
| **Research** | Existing search providers and tiered routing; saved chat Research evidence and Research-to-Studio artifact handlers. | Basic Research runs through Chat. Live production compact config v1 enables `BOR_CORE_RESEARCH_HANDOFF_ENABLED`, so saved Research/Studio handoff routes are exposed. Production Tavily Extract is direct to Tavily, cap 8 URLs/day, and does not traverse the application Worker's VPC binding. Issue #156 Gate B/C remain open. The checked-in `wrangler.jsonc` is a fail-closed candidate baseline and is not a faithful copy of the active compact production config. | **Basic Research implemented; unified handoff and egress/privacy acceptance open.** |
| **Memory** | Personal Memory API and `readCoreMemory` bridge are wired into Chat with authenticated-session reauthorization. Workspace Memory route and write fence exist. | Live compact config v1 also enables `BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED`, and the paired cleanup schema marker is present. Personal account Memory is not the same as shared project/task memory. The Worker remains on an older source commit than current main. | **Personal + per-chat workspace Memory enabled in live config; full project/task Memory and current-main parity not proven.** |
| **Automations** | D1 consent, prepare/confirm/revoke, list, schedule, tick, lease/cursor and bounded review enqueue modules exist. | Live compact config v1 enables `BOR_CORE_AUTOMATIONS_ENABLED`, so consent/prepare/confirm/revoke/list HTTP routes are exposed. Version 1 does not admit `BOR_CORE_AUTOMATION_TICK_ENABLED`; that flag resolves false, and the live Worker cron schedule inventory is empty. Tests use synthetic schedules/reviews. | **Automation consent/review HTTP routes enabled; scheduled execution is OFF and hosted tick/recovery not proven.** |
| **Agent** | Managed Agent and bounded Responses transports, durable request/pin helpers, lifecycle adapter and synthetic transport tests exist. | No Agent dispatch route is imported/wired in the main `src/index.js` request router. The transports require server-supplied authorization callbacks and default-off environment flags. PR #775 remains an old-base draft with overlapping paths; it is not a merged runtime. | **Transport/lifecycle candidate only; no accepted customer-facing Core Agent runtime.** |
| **Forge** | Staging HTTP handler, D1 admission/approval/reviewed-patch stores, signed receipt verification and private runner transport exist. | The staging handler expects a dedicated staging origin, `BOR_FORGE_STAGING_ENABLED`, runner binding and receipt keys. It is not wired into the main `src/index.js` route. Private/offline tests and lab fixtures do not prove live production Forge execution or arbitrary-code isolation. | **Isolated staging candidate; live Core-to-runner execution and effect proof open.** |
| **Studio** | Saved-report, Research artifact, image-job, document-coverage, image-read and voice route modules exist. | The live compact config v1 enables `BOR_CORE_STUDIO_REPORT_ENABLED`, `BOR_CORE_STUDIO_INSPECT_ENABLED`, `BOR_CORE_STUDIO_REPORT_STORE_ENABLED` and Research handoff. Image and voice have separate gates: production `BOR_IMAGES_ENABLED=false`, `BOR_VOICE_ENABLED=false`; Vision is enabled separately. | **Research/report/inspect routes enabled; AI image and voice generation OFF; multimedia quality/storage acceptance open.** |



### Live production compact Core config — read-only inspection, 2026-12-23

The Cloudflare Worker Settings API was read without requesting secret values. `BOR_CORE_RELEASE_CONFIG` is version 1 and explicitly enables the nine bounded Phase One flags plus `BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED`: Tasks read, Journal read/list, Connectors read, Research handoff, Studio report/inspect/report-store, Automation HTTP and chat-workspace Memory. `BOR_CORE_CLEANUP_SCHEMA_READY=memory-studio-v1` is present. The compact resolver deliberately leaves all deferred flags false, including Automation tick, durable chat admission, strict provider dispatch, OpenAI recovery, recovery pilot and Forge staging.

A separate read-only Worker schedules query returned an empty schedule list. Therefore Automation HTTP consent/review endpoints are enabled, but there is no scheduled Automation tick on the live Worker. This distinction matters: enabled Automation routes do not prove scheduled execution.

The same settings snapshot showed Vision true, Images false and Voice false. This is configuration evidence only, not proof of capability quality or full end-to-end acceptance. Production version 769 remains 14 commits behind current main; do not claim the latest source matrix is deployed.



## Historical staging evidence — correctly scoped

Earlier acceptance records contain meaningful local/staging integration evidence, but they are explicitly narrower than complete seven-capability hosted execution:

- Core workspace run #702 recorded 52/52 passing for actual application-router paths with local SQLite and synthetic AI/search: Memory opt-in/retrieval in Chat, Research publication, persisted Studio report, Automation zero-cost consent/revoke and owner isolation in one workspace.
- Session revocation run #703 recorded 51/51 passing across history list/detail/rename/delete-one/delete-all races.
- App integration PR #704 recorded 3046 regression pass / 0 fail / 2 skip and 1044 browser pass / 12 skip on its exact candidate.
- Private Forge lab PR #4 recorded 52/52 passing for prebound admission, single-use approval, publisher/transport rechecks and signed receipts. The follow-up main integration PR #705 was explicitly described as **local integration, not live remote Forge execution**.
- The historical final-acceptance document explicitly says the local seven-capability task projection used seeded journal events, and that actual Agent and Forge execution/approval/effect-receipt integration was not established.
- The Core metering adapter validation explicitly lists actual Chat, Agent, Automation, Forge, Studio generation adapters, server authentication, approval and artifact handoff as outstanding gaps in that candidate.

These historical passes must be preserved as evidence for the paths they actually exercised. They are not discarded, but they cannot be promoted into a claim of seven real end-to-end capabilities. The current production compact-config snapshot separately shows Research/Studio report, Workspace Memory and Automation HTTP flags enabled, while Automation tick remains off, Agent/Forge remain default-off and Images/Voice remain off. Current main is also newer than the deployed production source.
## Shared-runtime acceptance gaps

The following are not yet proven by the current-main source and offline test evidence:

1. A single server-authenticated principal and workspace-membership boundary used by every capability, including background jobs and private service bindings.
2. A runtime capability registry that binds exact input/output schemas, availability, permissions, data classification, side effects and trusted adapter implementation. The current registry is metadata-only.
3. One durable task lifecycle joining plan, dispatch, approval, provider/runner observation, measured usage settlement, cancellation and reconciliation. Current task projections are read-only; several execution prototypes remain offline/evaluation-only.
4. Atomic budget reservation and measured-cost settlement across text, image, voice, embeddings, search, tools, Agent and Forge. Fixture arithmetic and synthetic ledgers are not provider invoice reconciliation.
5. Actual hosted proof for each enabled capability using isolated synthetic identities, including cross-owner denial, consent revocation, cancellation, retries/unknown outcomes, restart recovery and artifact handoff.
6. Evidence that all flags, bindings, cron schedules, routes and database schemas match the exact candidate in a protected no-spend staging environment.
7. Production parity: deployed Worker source/configuration must be reconciled to the exact accepted main SHA before any release decision.

## Current verification evidence

- Main at the time of review: `9fe1938b80fc6b0513e4ef503f661c000d8da172`.
- Mainline checks observed for the preceding exact source before the documentation-only changes: unit/syntax/preview, E2E, browser matrix, creative browser, release bundle, isolated container, native recovery and offline scan passed. PR #824 then passed its exact-head checks and merged as `9fe1938b80fc6b0513e4ef503f661c000d8da172`; the opt-in external DNS rebinding check was skipped. These results prove code/test/build behavior for those SHAs, not hosted seven-capability execution.
- The seven-capability workflow test is explicitly offline/synthetic and must never be summarized as seven live capabilities.
- Production Worker version 769 was observed at 100% traffic from source commit `73892b58f7593345f0068d36f48ecd717a478129`, an ancestor 14 commits behind reviewed main `9fe1938b80fc6b0513e4ef503f661c000d8da172`. Live Worker Settings API reports compact release config v1 enabling the bounded Phase One routes listed above; `BOR_CORE_AUTOMATION_TICK_ENABLED` remains false and the cron schedule list is empty. No production deployment is performed or authorized by this document.

## Recommended implementation sequence

1. Keep Chat and existing Research/Memory behavior stable; do not change the production Reader or its 8-URL/day compatibility cap in this workstream.
2. Finish the Core shared-runtime design against actual current adapters: trusted principal/workspace, versioned capability schema, explicit approval, budget reservation, durable journal and receipt verification. Reuse existing modules only where their runtime contracts fit.
3. Deliver one vertical slice at a time in isolated staging. Start with a read-only Research → Studio artifact handoff; prove actual route, D1 ownership/session fences, artifact bytes/digest and readback. No provider spend.
4. Add Automation only after consent/revocation, dedicated cron, lease/cursor and crash recovery are proven in protected staging.
5. Add Agent and Forge dispatch only after budget holds, one-shot dispatch, immutable provider/runner receipts, no-retry-on-ambiguity and independent effect observation are connected to the same durable task lifecycle.
6. Complete image/voice/document coverage, storage retention, export/deletion and backup/restore proof as separate Studio gates.
7. Re-run exact-current-main unit, E2E, browser, native recovery, security and cost suites; then protected staging proof. Founder approval of exact SHA and release scope remains required before production deployment.

## Explicit no-go boundaries

- No production deployment, D1 migration, feature-flag activation, cron activation or service-binding change.
- No paid provider inference, Agent dispatch, Forge execution, customer billing or payment gateway work.
- No production backup export/restore. The second authorized private-chat backup attempt failed; Issue #382 explicitly prohibits a third export without new informed owner approval and root-cause remediation.
- No change to the existing production Tavily Reader behavior or quota.
- A successful CI run, merged PR, source module or synthetic test does not equal production readiness.

**Overall status: PARTIAL IMPLEMENTATION — SEVEN-CAPABILITY RUNTIME NOT ACCEPTED — PRODUCTION RELEASE HOLD.**
