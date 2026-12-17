# BOR AI — release continuity / handover (2026-12-17)

Status: **release candidate assembled; default-off commercial/Agent paths only; production activation gates remain OPEN / NO-GO.**

This document records verified evidence and remaining release gates. It is not a release approval, activation approval, or permission to spend. No secret values are stored here.

## Git / PR state

- Repository: `muhriskiawan23/ai-command-center` (public source mirror; QA credentials are not kept in this repo).
- `main` baseline: `42bad565d86ff9dd0418d8931930dca804846b0b`.
- Candidate branch: `release/v761-scan8-integration`.
- Candidate code commit validated locally before this document: `29759c1223ed9b3bdf96ee391d605112174b486d` (163 commits ahead of `main`, 113 files changed in the branch).
- Open draft PR: #775 (base `main`, head `release/v761-scan8-integration`). This branch supersedes review-only PR #771 and stacked validation PRs #772–#774; those remain separate drafts, not unified release evidence.
- No files under `migrations/` changed. All SQL added on this branch is evaluation/rehearsal SQL under `evaluation/` and commercial billing candidate SQL under `commercial/billing/`; none is applied automatically.
- The exact CI run for the final PR head must be read from PR #775 checks/runs. Earlier local evidence below does not substitute for exact-head CI.

## Completed in this checkpoint

- Checked out and verified clean tree on `release/v761-scan8-integration` at `29759c12`.
- Local full repository test suite at `29759c12` with Node.js `v22.16.0` and npm dependencies installed via `npm ci --ignore-scripts`:
  - `node --test` → **4148 tests, 4145 pass, 0 fail, 3 skipped** (exit 0, ~133s).
  - The three skipped tests are the pre-existing skipped cases; no test was edited or bypassed to produce this result.
- `npm run check` (`node --check src/index.js`) → PASS (exit 0).
- `npm run preview` (`wrangler@4 deploy --dry-run --outdir .wrangler/deploy --config wrangler.jsonc`) → PASS (exit 0, no deployment).
- Secret exposure guard:
  - `node --test tests/security-secret-audit.test.js` → 7/7 PASS.
  - `node scripts/security-secret-audit.mjs --history --build` → PASS on exact `29759c12`: `pass:true`, `unscanned:0`, no current credential matches; only reviewed historical synthetic fixture categories were classified (`bor-developer-known-widget-fixture`, `bor-developer-known-stage3-fixture`). No raw credential data was emitted.
- Opened draft PR #775 to `main` with the exact commit, scope and remaining gates.
- Verified live production public health read-only: `GET https://app.getborai.com/api/health?deep=1` → HTTP 200 `{ok:true, service:"BOR AI", checks:{database:true, aiBinding:true}}`.
- Verified live production public config read-only: `GET https://app.getborai.com/api/config` → HTTP 200 showing task read, chat workspace memory and automations enabled; automation tick disabled. No paid or mutating request was made.

## Scope integrated by the candidate (all new paths default-off)

- Bounded OpenAI Responses/Agent lifecycle composition (`src/core/agent-commercial-*.js`, `src/core/openai-agent-*.js`) with server-only claim, hold, measured usage, settlement and cancellation fences.
- Owner-gated result/status routes wired in `src/index.js` only when their explicit flags are `true`; otherwise 404:
  - `/api/core/agents/result` (`BOR_CORE_AGENT_RESULT_PILOT_ENABLED='true'` plus bounded Responses enabled and pinned owner/origin).
  - `/api/core/agents/dispatch-status` (`BOR_CORE_AGENT_STATUS_PILOT_ENABLED='true'` plus pinned staging-only owner/origin).
- Creative AI usage cost validation shared module (`src/core/creative-usage-cost.js`) retaining existing reviewed tariff formulas; Creative AI image/voice remain disabled by default.
- Scan8 review scheduler budget (`reviewScan8`, attempts 1, scan 8) and `review-single-scan8-v1` dedicated scheduler profile; existing v2 default unchanged.
- Automation task key encoding optimization producing identical keys; existing default tick behavior unchanged when compact/deferred flags are off.
- Managed Agent cancellation transport extension with durable claim hook and no automatic retry; default-off.
- Offline evaluation/native-D1 fixtures and no-deploy workflows covering the above. No provider calls, credentials, or production writes were added to default paths.

## Unfinished work / blockers

1. **Exact-head PR CI is pending.** Draft PR #775 head must pass its actual workflow runs (unit/preview/security/native/E2E etc.) before any merge or deployment decision. Do not claim CI pass until confirmed from the run logs for the exact head SHA. The previous head `29759c12` ends in a `[skip ci]` commit message; this document commit intentionally triggers PR CI.
2. **Commercial activation remains blocked (unchanged):**
   - Production active `ai-command-center` v757 (`32cc771f-3e48-48bf-8eb5-228ee4952631`, 100% traffic; per recorded production inventory) has only the `DB` binding and no dedicated commercial DB binding (`DANA_COMMERCIAL_DB` absent).
   - DANA merchant authorization and current support/maintenance state are not confirmed; no payment-gateway work is authorized.
   - Approved production tariff/model/project policy, commercial ledger promotion/binding review, independent security/finance attestation and explicit owner release approval are still required before enabling managed sessions, Responses Agent dispatch, Creative AI images/voice or commercial checkout.
   - Recorded inactive commercial staging DB `bor-ai-commercial-billing-private-staging` remains quarantined (v13 `825814e7-13e1-48be-b56b-51535772a43d`, zero bindings/schedules, no public ingress). Do not promote or create databases without a separately approved change.
   - Recorded inactive Worker v759 (`9c0cef7b-e21d-4723-8a96-b205440088ef`) is not deployed and must not be assumed to contain this branch.
3. **Production deployment path caveat (fail-closed):**
   - Active v757 has a reviewed 62-binding configuration (including compact release vars `BOR_CORE_RELEASE_CONFIG`, `BOR_FREE_QUOTA_PROFILE`, `BOR_CORE_CLEANUP_SCHEMA_READY`) that is not fully represented in `wrangler.jsonc`.
   - `bor-ai-deploy.yml` uploads with `wrangler versions upload` without `--keep-vars` and then enforces binding parity before promotion. A routine dispatch from current `main` would upload an inactive candidate lacking production vars and fail the parity check before promotion; it must not be treated as a working production release path without a separately reviewed configuration/generation fix.
   - Do not dispatch a production deploy with `apply_db_migrations=true`, paid image activation, billing shadow, or paid smoke inputs under the $0 additional-budget constraint.
4. **Native Workerd/D1 proof status:** Cloud/locally pinned Wrangler native proof for the latest commercial composition is covered by the PR's `BOR Core native Responses split D1 proof (NO DEPLOY)` workflow (exact head) and local probe. Report only the actual run result for the final SHA; do not reuse older candidate counts as evidence for this head.
5. **Previously recorded blockers still apply:** no new paid APIs/upgrades/resources; keep seeking only evidence-backed OpenAI usage; DANA authorization pending; BOR Social Agent untouched.

## Rollback / safety notes

- No production mutation, migration, DB deletion, secret change, traffic change or paid provider call was performed in this checkpoint.
- If any future deployment is separately approved, evaluate rollback by version promotion back to the currently active v757 version (`32cc771f-3e48-48bf-8eb5-228ee4952631`) only after verifying current active version/bindings read-only; rollback must preserve secrets and never delete D1 databases or versions. Cloudflare D1 Time Travel bookmark verification is required before any schema-changing release.
- Repository constraints: no force push, no bypassing branch protection/review, no faking test evidence, no disabling security, no printing secrets.

## Next steps

1. Watch PR #775 exact-head CI. If any workflow fails, inspect only the failing job summary, fix on `release/v761-scan8-integration` with a new commit, and re-run exact-head CI. Never modify tests merely to hide a regression.
2. If all required CI workflows pass for the exact head and no critical/high security issue is found, the code may be proposed for merge only as a default-off integration change. Keep commercial activation flags off and preserve production v757 configuration/rollback.
3. Before any production deployment, resolve the 62-binding config preservation path through an explicitly reviewed release workflow/config change (or confirm the approved release path preserves all active bindings), then verify exact-main CI, preview dry-run, D1 migration list (expect no pending migration), and post-deploy public health/config/smoke with zero paid API calls where possible.
4. Keep commercial Agent/Responses/Creative AI activation blocked until DANA support authorization, approved tariffs/project policy, dedicated production commercial binding review, independent security/finance evidence and explicit owner release approval exist.
5. Reconfirm DANA merchant/support state separately; do not infer authorization from service maintenance end dates.
