# BOR AI V3: dedicated, unexposed staging (30 Nov 2026)

This is a release safety checkpoint. The base V3 source ZIP was tested locally, but a full regression run on the exact GitHub merged commit has **not** yet been completed. Do not treat the local snapshot test count as merged-commit validation.

## Approved staging resource

- Worker candidate: `bor-ai-v3-app-staging` (not yet deployed).
- Dedicated D1: `bor-ai-v3-isolated-staging-20261130`, ID `b3df3d18-d572-428d-bce5-c1442a71f90f`.
- Cloudflare account: existing BOR AI account.
- Do not point this staging Worker at `bor-ai-chat` production D1 or `bor-ai-luna-staging` shared D1.
- Generator: `node scripts/prepare-v3-app-staging.mjs`.
- Output `wrangler.v3-app-staging.generated.jsonc` is gitignored, `workers_dev: false`, `preview_urls: false`, no routes or schedules.
- All paid external provider paths, plugin write actions, images, URL reader and account recovery are deliberately switched off by default.
- No secrets are copied from a production Worker, and the new D1 starts empty.

## Before any staging upload

1. Verify GitHub candidate and tests from that **exact** commit. Baseline snapshot test numbers do not qualify.
2. Check the new D1 schema against the checked-in migrations and the initial UI/API endpoints. Apply only additive, reviewed migrations to the dedicated D1; no production DB or shared staging DB mutation.
3. Validate a local Worker bundle, including assets and bindings. Do not inherit secrets from a different Worker version.
4. Keep the staging Worker unexposed until an authorized protected access path is configured and tested.
5. Record rollback and any Cloudflare denial details. Never try to evade platform auto-review.

## Before any production change

Revalidate bindings, secret presence (not secret values), migration compatibility, regression results, rollback and cost guard. Production `ai-command-center` must remain on its known-good version until these gates pass.

## Voice hold

Voice Assistant is postponed by the owner. The app status route must never contact the Voice service when `BOR_VOICE_ENABLED` is absent or is not exactly `true`. Staging explicitly sets `BOR_VOICE_ENABLED=false`. The paid Voice feature is not part of the V3 production release gate.

## 4 December 2026 — live inventory gate (read-only)

The original document above is historical. Exact candidate 504322a4196d1b23606b0e00db3fd83c66bff000 passed four GitHub Actions workflows, including the isolated V3 dry run. The separate live staging Worker exists; a read-only Cloudflare inventory showed its dedicated D1 and limiter, no public workers.dev or preview URLs, no staging custom domains, routes or scheduled triggers, expected disabled flags and zero caps, but an actual AI binding remains. The no-spend live gate is **not passed**. Production remains on its previous version. No settings changed during this audit.

Before a future authorized staging release, use `node scripts/validate-v3-staging-inventory.mjs /path/to/redacted-inventory.json` from the exact reviewed checkout. Populate the local inventory from authenticated read-only settings, subdomain, complete domain/route lists, and schedules reads. Require all reads to succeed and all pages to be accounted for. Fields: `worker`, `ingressEnabled`, `previewsEnabled`, `routeCount`, `customDomainCount`, `scheduledTriggerCount`, `stagingDbId`, `productionDbId`, `bindings`. Each binding has name/type, D1 has id, rate limiter has namespace_id and simple limit/period, known plain-text flags have text. Secret records contain **only name and type**. Never save credential values or commit live inventories. Do not infer zero from failed or incomplete API reads. The validator compares against the canonical generator, denies extra bindings and verifies exact flag values. It does not collect or authenticate inventory evidence, validate schema/runtime/asset content, authorize deployment, or permit ingress. Record exact deployed version and repeat readback after any separately approved remediation. Protected ingress is a separate release decision; keep staging held until it is approved and tested. No production mutation or paid model use is authorized by this document.

## Research to Studio D1 rehearsal

Generate the rehearsal package from the reviewed checkout. Its baseline matches the 16 migration names observed in the isolated V3 staging ledger on 4 December 2026. The Core candidate contains the existing workspace, journal, evidence and response-link schemas in dependency order. The manifest records the checksum of every baseline file, the source components and the combined SQL.

```bash
bor_rehearsal="$(node scripts/prepare-core-research-staging.mjs)"
npx --yes wrangler@4.165.0 d1 migrations apply DB --local \
  --config "$bor_rehearsal/wrangler.baseline.jsonc" --persist-to "$bor_rehearsal/d1"
npx --yes wrangler@4.165.0 d1 migrations apply DB --local \
  --config "$bor_rehearsal/wrangler.candidate.jsonc" --persist-to "$bor_rehearsal/d1"
npx --yes wrangler@4.165.0 d1 migrations list DB --local \
  --config "$bor_rehearsal/wrangler.candidate.jsonc" --persist-to "$bor_rehearsal/d1"
node --test tests/core-research-staging-package.test.js tests/core-chat-research.test.js
```

Both Wrangler configs bind the same synthetic local database. The candidate directory contains one additive SQL file. To verify preservation, the tests apply the candidate to a D1-shaped baseline with an existing synthetic answer and check the schema, rows and foreign keys. The Research browser scenario uses the same SQL bundle in its test database.

The current rollout keeps `BOR_CORE_RESEARCH_HANDOFF_ENABLED` off. For any separately approved staging activation, confirm the current ledger, check for pre-existing `core_*` objects, verify the candidate checksum and finish the live binding and protected-ingress review. Model-backed chat needs real provider authorization to run on a live Worker. The no-spend browser scenario uses test fixtures. Deactivation uses the feature flag and retains the additive schema for investigation or reactivation.


## 5 December 2026 — protected staging readiness (read-only)

This supersedes the historical live inventory status above. Exact integration commit `21cfc10e952dd360a8ca69fefe78e10d8c060d2e` passed all four GitHub workflows, including canonical E2E and isolated no-spend preview. PR #524 remains draft. The live staging Worker is still v9 (`b112e716-6ec9-489a-b0e6-045539b43b4d`, 100% traffic), annotated `b3e4806b`. The candidate is 36 commits ahead, zero behind that annotated source, with no SQL changes. Annotation is not a cryptographic bundle attestation.

- Live v9 version inventory: dedicated staging D1, isolated rate limiter, assets, 26 expected plain-text configuration flags, two secret bindings (names/types only), no AI binding or provider credentials. All paid caps remain zero and web search kill switch is on. No workers.dev, preview URL, or schedule is enabled. Custom hostname `v3-staging.getborai.com` exists. Earlier Access audit confirmed one self-hosted app and one email allow policy with no bypass policy in that app. The previous strictly unexposed inventory validator must not be treated as a protected-ingress validator.
- Dedicated D1 read-only checks: migration ledger 17 entries (baseline 16 plus `0031_core_research_studio.sql`), 14 Core schema objects, zero foreign-key violations, zero rows across workspaces, tasks, journals, events, artifacts and chat-research mappings. Do not reapply migration 0031. No production or staging data was changed.
- Anonymous HTTPS HEAD from the local execution environment failed DNS resolution (curl exit 6, HTTP 000). This does not prove that Access is enforced at the edge or that the hostname is unavailable to other clients.
- The exact candidate preview build passed, but the preview workflow does not publish its compiled Worker bundle as an artifact. The run artifact list is empty. A trusted checkout/build environment with official deployment authorization is still required; do not deploy a reconstructed or unverified bundle.

### Remaining staging gates

1. Obtain the exact CI-validated checkout and verify clean source, reproducible pinned Wrangler bundle and asset manifest. Preserve staging-only bindings, no-spend configuration and existing rollback version.
2. Verify the protected hostname anonymously redirects to the configured Cloudflare Access login, and verify owner-authenticated access without copying or sharing credentials. Do not weaken Access or expose alternative ingress.
3. Upload only to the dedicated staging Worker after validation and required deployment authorization. Check exact version, all bindings and flags, protected routes, and rollback to v9. No SQL migration is needed for this candidate.
4. Test the Research–Studio journal inspection and Shared Tasks with isolated synthetic data, owner isolation, repeated requests and measured resource limits. Flags remain OFF unless a separate staging activation is authorized. No provider inference or production changes. Remove any synthetic fixtures using reviewed cleanup only.
5. G4 budget reconciliation, G5 Forge receipt/review binding, and release approval remain open; CI success does not close these gates.
