# Core release integration handoff — 2026-12-08

> **Founder policy revision — 2026-12-12 WIB:** See [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606), [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) and [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520#issuecomment-7637314638). Blanket internal independent human security/privacy review and independent billing/finance attestation are **NOT REQUIRED BY INTERNAL POLICY — NOT INDEPENDENTLY ATTESTED**. Rp0 reviewer budget; recruitment stopped. Historical human-review requirements below are superseded only as to reviewer identity/attestation. All technical controls, independently verifiable provider-origin evidence, applicable external audit/legal/contractual obligations, residual-risk acceptance, G10 and exact-candidate founder approval remain mandatory. This does not mark any technical gate PASS or authorize deployment, paid calls, or commercial activation.


**HOLD / no deploy / no paid activation.** Engineering assessment, not independent approval.

## Evidence

- #663 head 069cb6b6cf7723e0020e61f4d2bae7f1ac72fe85, [48065384315](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48065384315): 110/110 offline, 5/5 isolation, 26/26 native.
- Artifact outbox head 8ab21d295ea4601f5bc4fd130cf02fda513d82f1, [48066101020](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48066101020): 114/114 offline, 5/5 isolation, 29/29 native, 16 local migrations, second Worker restart. Outbox content is synthetic, bounded and immutable. Publication requires measured settlement; recovery never redispatches. Output lost before durable staging cannot be reconstructed or silently replayed.
- Successor af6a314432f83ce5299466b2e111801eac0051bf adds exact-head no-deploy integrated CI [48066175617](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48066175617), plus focused [48066175247](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48066175247). Not a hosted test.

## Actual adapter and workspace boundaries (source inspection)

Pinned application source: 069cb6b6cf7723e0020e61f4d2bae7f1ac72fe85.

- `src/text-provider-failover.js`: withTextProviderFailover uses the OpenAI chat completions endpoint, reserveProviderBudget and Workers AI fallback, including streaming. This is a separate cost path. Before live integration, every actual dispatch and fallback must bind server identity and independent attempt reservation; do not blindly retry an ambiguous charge. Streaming usage, terminal failure, response truncation and receipt identity require actual evidence.
- `src/index.js`: chat, tool re-inference, fallback and env.AI.run paths. Inventory is partial, not proof all paths are covered.
- `src/image-jobs.js`: processImageJob has actual OpenAI generations/edits requests plus separate job lifecycle. Validate per-model size/quality/count pricing, actual receipt and output/storage recovery before linking to unified metering.
- `src/core/research-artifact.js`: existing real application implementation uses core_artifacts/core_artifact_versions/core_research_evidence, producer task finish event and scoped journal provenance. readStudioResearchEvidence validates digest and canonical evidence; prepareStudioEvidenceFence rechecks exact evidence in a transaction; handleStudioResearchArtifact derives owner from getSession, bounds params, requires rate limiter and rechecks session after read. Existing route `/api/core/studio/research-artifact` in src/index.js. This should be preserved. The synthetic gateway outbox is not a substitute for this production workspace schema. Do not import it into production or store raw prompts/secrets. Future bridge requires authenticated server scope, ownership/revocation, effect approval, retention/deletion/export, durable object storage and explicit publication semantics. Cross-workspace and cross-task artifacts require separate authorization; do not infer permissions from a reference or digest.
- Tool/voice/embedding/external usage requires real provider-specific units, approved rate cards and privacy policy. The synthetic typed adapter's units are not actual commercial tariffs.

## Hosted read-only preflight

Cloudflare management API GET inventory/deployments/settings, 2026-12-08, no writes, no database queries, no secret values retained. Observed:

| Worker | Deployment version (100%) | Created UTC |
|---|---|---|
| bor-ai-v3-app-staging | 8c4ca145-adb5-4dc5-98dc-a7b2a211d43e | 2026-12-06 22:55:07 |
| bor-ai-billing-staging | 4de8face-7430-4056-9872-16bd93374b93 | 2026-11-19 16:23:37 |
| bor-ai-core-recovery-private-qa-20261207 | 33293533-ea77-4b45-9b64-d2fc8a076392 | 2026-12-06 23:30:39 |

App staging has DB and CHAT_LIMITER bindings, no AI binding in settings inventory. Its URL_READER_ENABLED plain-text flag is false; candidate also has false. Live production Reader state is not established; historical security issue #156 requires off while owner says do not disable. No changes made. Existing D1 inventory includes billing staging, chat and recovery rehearsal databases; metadata num_tables=0 is not proof of empty database. No newly approved disposable target is identified for this exact head. Stage2 target reuse is prohibited per #253. No hosted E2E test or provider call performed.

## Gate decision and evidence required

| Gate | Status | Next evidence |
|---|---|---|
| Durable artifact recovery | Native local PASS on 8ab21d29 | Exact final head, production storage retention & recovery review |
| Actual provider integration | OPEN | Authenticated staging transport, each entrypoint, real receipt shape and bounded cost, no bypass |
| Production workspace integration | OPEN | Actual schema/route integration and tenant/revocation/retention proof on authorized staging, migration approval |
| Hosted E2E | BLOCKED | Fresh approved disposable target, exact version, no real user data, synthetic/no-provider hosted failure injection, cleanup plan |
| Provider cost reconciliation | OPEN | Provider-native account/project/model/window cost export, source provenance, approved rates, documented finance review; synthetic signatures not genuine invoices |
| Technical security review | OPEN | Exact commit and deployment version evidence, secret/tenant/payment gates #606 and Reader #156; resolve critical/high findings and unassessed material risks |
| Final release | HOLD | All gates reviewed, rollback/kill switch, explicit owner approval. Payment remains deferred. |

Hosted preflight metadata is not a runtime validation or proof of production configuration. No payment gateway, remote migrations, deployments, paid calls or feature flags changed.
