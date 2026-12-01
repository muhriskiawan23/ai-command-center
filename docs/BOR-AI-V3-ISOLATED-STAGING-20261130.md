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
