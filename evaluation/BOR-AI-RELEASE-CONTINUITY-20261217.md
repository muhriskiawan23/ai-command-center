# BOR AI — release continuity / handover (2026-12-17)

Status: **release candidate assembled and CI-validated; default-off commercial/Agent paths only; production activation gates remain OPEN / NO-GO.**

This document records verified evidence and remaining release gates. It is not a release approval, activation approval, or permission to spend. No secret values are stored here.

## Git / PR state

- Repository: `muhriskiawan23/ai-command-center` (public source mirror; QA credentials are not kept in this repo).
- `main` baseline: `42bad565d86ff9dd0418d8931930dca804846b0b`.
- Candidate branch: `release/v761-scan8-integration`.
- Last full CI-green code commit: `90330a9d9465fd50fad2f17d25b46be8bff5887f` (PR #775 initial candidate, 164 commits ahead of `main`). Exact final branch head is tracked in PR #775 checks.
- Subsequent commit on this branch adds one canonical commercial-ledger regression test (`tests/dana-commercial-notify-runtime.test.mjs`), an effective-paid-term fence and focused test for the native rehearsal fixture (`evaluation/term-posting.mjs`, `evaluation/core-agent-commercial-settlement-native.js`, `tests/fixtures/probe-core-agent-commercial-term-posting.mjs`), and this handover text. Exact-head CI must pass for that final head before any merge/deploy decision.
- Open draft PR: #775 (base `main`, head `release/v761-scan8-integration`). This branch supersedes review-only PR #771 and stacked validation PRs #772–#774; those remain separate drafts, not unified release evidence.
- No files under `migrations/` changed. All SQL added on this branch is evaluation/rehearsal SQL under `evaluation/` and commercial billing candidate SQL under `commercial/billing/`; none is applied automatically.
- The exact CI run for the final PR head must be read from PR #775 checks/runs. Earlier evidence below does not substitute for exact-head CI on the final commit.

## Verified evidence

### Exact-head CI on `90330a9d` — all 17 PR checks passed

- `BOR AI tests` run `50076889563`: full suite `node --test` → **4148 tests, 4145 pass, 0 fail, 3 skipped**; Worker syntax check and Wrangler dry-run preview passed; synthetic rollback/replay and DO-to-D1 offline contracts passed.
- `BOR AI e2e` run `50076889636`: full suite passed, browser Playwright matrix → **1100 passed, 12 skipped, 0 failed**.
- `BOR Core native Responses split D1 proof (NO DEPLOY)` run `50076889605`: **10/10 pass** on pinned local Workerd/Miniflare with separate isolated D1 bindings, including the actual commercial migration and the orchestrated approved Agent lifecycle.
- `BOR AI managed agent cancellation (NO DEPLOY)` run `50076889586`: **33/33 pass**.
- `P0 credential exposure audit` run `50076889616`: pass, no credential leak.
- Other PR checks passed: compact v2 native local proof (run `50076889575`), hosted automation v2 bundle (run `50076889612`), preview build (run `50076889630`), isolated creative release verification, workspace redesign and browser matrix, bounded Responses count proof, and V3 isolated preview.

### Local evidence at the current tree (Node.js `v22.16.0`)

- Full repository suite after adding the canonical commercial-ledger test: **4149 tests, 4146 pass, 0 fail, 3 skipped** (exit 0, ~137s). The three skipped tests are pre-existing skipped cases; no test was bypassed.
- Focused term-posting and commercial lifecycle/regression tests: **35/35 pass** (`probe-core-agent-commercial-term-posting.mjs`, canonical commercial ledger test, Agent commercial settlement/composition/lifecycle suites).
- `npm run check` (`node --check src/index.js`) → PASS.
- `npm run preview` (Wrangler dry-run to `.wrangler/deploy`, no deployment) → PASS.
- Secret exposure guard: `node --test tests/security-secret-audit.test.js` → 7/7 PASS; `node scripts/security-secret-audit.mjs --history --build` → PASS with `pass:true`, `unscanned:0`, only reviewed historical synthetic fixture categories classified, no raw credential output.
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
- Commercial ledger integration tests/fixtures cover: bounded Responses holds and measured receipts against the canonical commercial migration, active effective paid term posting, exact expiry, replacement cutoff, reversal/missing-receipt denial, hold preservation on debit failure, duplicate replay denial and zero-charge release. Evaluation/fixtures are rehearsal-only; no live customer data or secrets.
- Offline evaluation/native-D1 fixtures and no-deploy workflows covering the above. No provider calls, credentials, or production writes were added to default paths.

## Unfinished work / blockers

1. **Final exact-head PR CI is required after the latest branch commit.** The prior candidate `90330a9d` passed all 17 checks, but the latest commit changes tests/fixtures/workflow and this handover document. Confirm the exact final head's PR #775 checks before any merge or deployment decision.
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
4. **Native Workerd/D1 proof status:** The PR's `BOR Core native Responses split D1 proof (NO DEPLOY)` workflow now also runs `probe-core-agent-commercial-term-posting.mjs` and the existing native two-D1 lifecycle probe. Report only the actual result for the final SHA; do not reuse older candidate counts as evidence for this head.
5. **Previously recorded blockers still apply:** no new paid APIs/upgrades/resources; keep seeking only evidence-backed OpenAI usage; DANA authorization pending; BOR Social Agent untouched.

## Rollback / safety notes

- No production mutation, migration, DB deletion, secret change, traffic change or paid provider call was performed in this checkpoint.
- If any future deployment is separately approved, evaluate rollback by version promotion back to the currently active v757 version (`32cc771f-3e48-48bf-8eb5-228ee4952631`) only after verifying current active version/bindings read-only; rollback must preserve secrets and never delete D1 databases or versions. Cloudflare D1 Time Travel bookmark verification is required before any schema-changing release.
- Repository constraints: no force push, no bypassing branch protection/review, no faking test evidence, no disabling security, no printing secrets.

## Next steps

1. Watch PR #775 exact-head CI for the latest head. If any workflow fails, inspect only the failing job summary, fix on `release/v761-scan8-integration` with a new commit, and re-run exact-head CI. Never modify tests merely to hide a regression.
2. Merge only as a default-off integration change after all required exact-head CI workflows pass, no critical/high security issue is found, and founder release approval for the exact SHA exists. Keep commercial activation flags off and preserve production v757 configuration/rollback.
3. Before any production deployment, resolve the 62-binding config preservation path through an explicitly reviewed release workflow/config change (or confirm the approved release path preserves all active bindings), then verify exact-main CI, preview dry-run, D1 migration list (expect no pending migration), and post-deploy public health/config/smoke with zero paid API calls where possible.
4. Keep commercial Agent/Responses/Creative AI activation blocked until DANA support authorization, approved tariffs/project policy, dedicated production commercial binding review, independent security/finance evidence and explicit owner release approval exist.
5. Reconfirm DANA merchant/support state separately; do not infer authorization from service maintenance end dates.
