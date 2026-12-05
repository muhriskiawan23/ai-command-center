# BOR Core — protected staging release gate
Date: 2026-12-05 (WIB). Track B, G7/G8/G10 supporting evidence.
This runbook is a proposed operational gate, not approval to deploy, enable flags or spend. The production worker and database are out of scope. Follow [Master Roadmap V2](BOR-AI-MASTER-ROADMAP-V2.md).

## Two profiles, never interchangeable
1. **Sealed inventory:** use the existing `scripts/validate-v3-staging-inventory.mjs` unchanged. No custom domains, routes, previews, workers.dev or schedules. All canonical bindings/values match. This is not evidence of protected ingress.
2. **Protected pilot:** exactly the approved staging worker, isolated D1, approved custom domain `v3-staging.getborai.com`, one host-wide Access application and an owner-only allow policy, no other routes/previews/workers.dev/schedules. This is a separate review, not a pass of the sealed validator. Do not normalize the live custom domain count to zero to make the sealed validator pass. A successful inventory comparison does not authorize execution.

## Read-only evidence (2026-12-05)
- Integration baseline 963a8d279d440faa63cbf803d7402a832f3132cf, #524; exact candidate #539 remains separate.
- Live staging deployment annotated b3e4806, active version b112e716-6ec9-489a-b0e6-045539b43b4d, 100%, created 2026-12-04 14:41:26 UTC. Not the integration baseline.
- Cloudflare settings GET: isolated D1 and rate limiter match generator; 26/37 plain text flags match, no mismatching present values or unexpected bindings. Eleven Core flags missing. Only expected secret binding names; no secret values requested or recorded. No Workers AI/provider secret binding.
- Subdomain and previews disabled; zero cron schedules, zero zone routes in enumerated account zone. One enabled staging custom domain.
- Access API: one exact self-hosted application, exact hostname, one allow policy with one email selector matching owner, no exclude/require selectors, one-hour session; no bypass or service-auth policy returned in complete application policy list. This verifies configuration only, not enforcement.
- Local anonymous HEAD attempts to /, /api/health and /api/core/tasks failed at DNS resolution. No HTTP response was observed; not an authentication pass. Route names for future tests must be verified against the exact deployed candidate before testing.
- CI 3/4 success, canonical E2E pending at checkpoint. No cloud configuration changes.

## Access scope and DNS follow-up (2026-12-05)
- Read-only complete account inventory returned three Access applications; zone inventory returned two. Host matching against observed domain/self-hosted-domain fields and account destination URI fields found one staging match in each inventory; exact account and zone application IDs are identical. No additional matching wildcard/path app in those returned fields. This is not a universal policy-precedence or origin-exposure proof.
- Exact app policy remains a single owner-email allow rule. The exact DNS hostname has one proxied AAAA record in an active zone. DNS metadata establishes configured routing, not external resolver availability.
- Actual local curl HTTPS HEAD to root, no credentials or redirect following: exit 6, HTTP status 000 (could not resolve host). Access enforcement NOT RUN; do not infer public denial or a DNS outage from this local result. Next probe from trusted network-capable runner, still no inference or runtime mutations.
- Baseline #524 at 963a8d27 remains three workflows passed; canonical E2E 47476143969 is in Playwright step. #539 exact 18cbaa31 compare: four commits, two expected files, zero divergence. Hold promotion until baseline passes; documentation and runtime changes remain separate.

## Required evidence before protected testing
Record each item as PASS / FAIL / NOT RUN; missing evidence is NOT RUN. Capture UTC observation time, exact source SHA, deployed version ID, percentage, and environment. Use redacted metadata only, never session cookies, bearer tokens, Access login query strings, secret values, customer data or private artifact contents.
- Confirm exact-head four canonical workflows passed; independently check branch head. A historical workflow pass is not candidate evidence.
- Generate no-spend config from reviewed source. All 37 expected flags (or the exact candidate's complete generated set) explicitly match; no AI binding, provider credential or unapproved binding. Confirm approved DB and limiter. Separate any requested activation from this no-spend review.
- Verify complete paginated Access application/policy inventory, including any overlapping wildcard or path application that could alter policy. Require exact domain and owner-only authorization; no bypass or unintended service auth. Verify origin exposure: no alternate routes, domains, previews, workers.dev or unapproved invocation paths. Do not interpret an application entry alone as proof.
- Keep the existing active staging version as rollback reference. Snapshot non-secret configuration and binding names; determine how rollback restores configuration and data compatibility. Never delete or replace the isolated database to obtain a clean result. No production target, no live migrations or uploads without appropriate separate approval.
- Obtain explicit approval before uploading or deploying any candidate; ensure trusted Wrangler runner and bundled static assets. A zero-traffic upload, activation and rollback are distinct operations. Verify after any approved change with read-only queries.
- From a network-capable trusted environment with no cookies or authorization, perform bounded HTTPS requests without redirects to the approved host. Test root and actual protected API routes confirmed from candidate source; capture status and only redacted redirect origin. Require Access challenge/deny with evidence of expected Access tenant (not a generic app 401, arbitrary redirect, DNS failure or HTTP success). Do not send login requests, OTPs or attempt bypass. Fail closed on any unexplained response. Probe alternate known ingress only if explicitly within staging scope; no discovery scanning.
- With separately authorized owner session, validate login and disabled-capability behavior without calling paid providers. Verify no provider attempts, no unapproved mutations, no customer data, and no secret leakage. Do not start model inference, automated jobs, connector writes or payment activity.
- F7/F8 resource/transport pilots require a separate approved synthetic test plan: explicit D1 statement and row-read accounting, CPU/memory evidence from actual runtime, session/consent revocation and cancellation, bounded retention/rollback; leave G7/G8 open until evidence is sufficient.
- Repeat inventory/identity check after probes; stale evidence, version drift, unknown quota or ambiguous result blocks advancement. Founder approval remains required for release.

## Fresh D1 capacity for the disposable resource pilot
The single-use v10 resource pilot requires one new synthetic D1 in the BOR AI account. The authenticated dashboard on 5 December 2026 showed Workers Free and 10 of 10 database slots in use. Quota for rows and storage is separate from the [account database limit](https://developers.cloudflare.com/d1/platform/limits/).

Immediately before any provisioning, record the Workers plan and D1 count/limit from the authenticated account dashboard. Independently enumerate all D1 database pages through the read-only API for the same account. In a local JSON file, enter these fields from the two observations:

| Object | Fields |
| --- | --- |
| `dashboard` | `accountId`, `observedAt` (UTC ISO timestamp with milliseconds), `plan` (`workers-free` when verified), numeric `databaseCount` and `databaseLimit` |
| `inventory` | `accountId`, `observedAt` (UTC ISO timestamp with milliseconds), `complete` (true only with the complete account-wide inventory), numeric `databaseCount` |

Set `BOR_PILOT_ACCOUNT_ID` to the independently verified account ID and run `node scripts/check-core-pilot-d1-capacity.mjs /path/to/snapshot.json`. The script returns exit 1 on full quota, conflicting counts, stale evidence over five minutes, or unverifiable inputs. Exit 0 records that a slot was visible at the two observations. This read-only check performs no API requests, authenticates no inputs, and reserves no quota. Refresh immediately before creating the database. Keep the local input uncommitted. The result carries no approval to provision, reuse, or delete any database. All of the pilot's other authorization, ingress, usage, telemetry and cleanup requirements still apply.

## F7 retention progress gate (local audit, v10 39ee8b7b)
The optional retention statement limits the indexed candidate scan to 32 old unconfirmed proposals, then excludes proposals referenced by receipts or consent history. This intentionally preserves audit records, but inconsistent referenced/unconfirmed records at the head of the index can prevent later abandoned proposals from being reached. A focused Python SQLite 3.46.1 in-memory harness using the exact DELETE predicate and a reduced synthetic schema reproduced the following outcomes across 50 passes per case (40 later abandoned proposals in each case):

| Older preserved proposals | Remaining after pass 1 | Pass 2 | Pass 50 |
| --- | ---: | ---: | ---: |
| 0 | 8 | 0 | 0 |
| 31 | 39 | 38 | 0 |
| 32 | 40 | 40 | 40 |
| 40 | 40 | 40 | 40 |

All preserved proposals remained intact. These are synthetic inconsistent-reference cases, not proof that normal confirmation creates such records or that any deployed database contains them. This is a cleanup liveness limitation, not evidence of unauthorized deletion, scheduler dispatch failure, or a live incident.

Keep `BOR_CORE_AUTOMATION_RETENTION_ENABLED` off for release readiness until the limitation is addressed and bounded resource usage is verified. Do not delete audit references to unblock the scan, or simply move the anti-joins ahead of LIMIT without measuring worst-case rows scanned. A proposed offline design is an independent durable retention keyset cursor (expiry, consent ref), atomically advanced with the existing checkpoint and reset only at end of scan. It must preserve references, maintain a bounded candidate window, recover after lease failure, and require separate schema review before any migration. Test at least 32/64 protected rows ahead of eligible rows, equal expiry, receipt/history references, cross-owner isolation, crash/replay, clock and consent boundaries, and full statement/row/CPU/memory budgets. No new retention activation or schema migration is approved by this note. G7 remains open.

## Exit criteria
Sealed inventory and protected pilot are different states. Protected readiness requires all relevant checks above with exact candidate evidence, no-spend and isolation preserved. This document is not a deployment command or permission grant. Current state: NOT READY (stale deployment, 11 missing flags, incomplete enforcement/rollback/resource evidence, canonical CI pending).
