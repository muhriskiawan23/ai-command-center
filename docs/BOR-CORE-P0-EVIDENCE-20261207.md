# BOR Core P0 evidence index — 2026-12-07 WIB

Status: HOLD / NO RELEASE AUTHORIZATION. Legal and merchant gateway work paused by owner; payment integrity is not waived.

## Evidence provenance (do not sum overlapping suites)
| Scope | Exact head | Run | Observed result |
|---|---|---|---|
| Original integrated candidate | 2357059d | 47735993818 | 2870 unit pass, 2 skip, 1004 browser pass, dry-run and credential scan |
| Original candidate DNS-only | e5220ff6 (pinned 2357059d source) | 47828617643 | 1 pass; actual DNS answers, mock HTTP transport |
| UI stale-detail and task capacity | 3fb54fb7 | 47868583948 | 35 Node, 120 browser pass |
| Bounded session checkpoints | be6debee | 47870022526 | 36 Node, 120 browser pass |
| Local native Workerd + D1 | 9d6803eb | 47870914043 | 15/15 HTTP cases, 2048 events, no real provider binding |
| Combined candidate before origin fence | eb0bcdb3 | 47871452248 | full unit step pass; full browser and artifact audit pending at time of writing |
| Shared automation/recovery origin fence | be1b5ec4 | 47872384704 | 37/37 Node/SQLite pass; zero failed/skipped |

| Full integrated validation | 5103ef9d | 47873038175 | 2880 pass, 2 skip, 1012 browser pass, history/build scan PASS |
| Staging configuration hardening | 7a900b2b | 47875805711 | 7/7 PASS, generated staging config |
| Parallel native and build proof | 97080ce1 | 47876898784 | 15/15 native HTTP, 14/14 scanner/config, 5144 historical blobs scanned, no unresolved recognized pattern or unscanned item |
| PR #646 credential audit | 97080ce1 | 47889025133 | 7/7 scanner tests, local Worker build and history/build scan PASS |

2026-12-08 update: PR #646 is draft; no merge or release authorization. Full integrated run at 5103ef9d completed successfully. The 97080ce1 validation changes affect configuration generator, test harness and workflows only; application runtime and UI remain unchanged. This is not a substitute for full exact-head verification. New integrated run is required on the successor head with the updated workflow and evidence index.

Each run is scoped to its own exact checked-out head. The latest branch stacks all source changes, but prior evidence does not prove the entire new head. Full integrated verification is required.

## Remaining hosted validation (not authorization)
- Active staging version 8c4ca145 is older than this candidate. Read-only configuration evidence: custom domain v3-staging.getborai.com, Access policy with one email selector and no bypass, workers.dev and preview disabled; dedicated D1; zero text caps and no AI binding. This does not establish ingress behavior or actual candidate CPU.
- Do not expose test routes, reuse customer accounts, or create a public preview. Do not overwrite active staging or production. For an exact-candidate hosted proof, separately approve the isolated target, synthetic fixture, ingress/authentication path, zero provider spend, resource budget and cleanup/rollback.
- Require anonymous denial, foreign owner denial, expired/revoked cookies, session switch and same-owner positive proof; measure wall/CPU and D1 query/row counts separately; repeat enough to report distributions, not a single timing.
- Verify active deployment IDs, DB identity, secret names only, access policy and provider flags before/after. Never log cookies, prompt content or credential values. Do not disable production URL Reader.
- Local warm wall time on 97080ce1, 6 samples each: list min/median/max 52.8/54.1/58.6 ms; detail 14.5/16.1/18.0 ms. These are not hosted SLOs or CPU measurements.
- 2026-12-08 resource preflight: account lists 21 Workers and 10 D1 databases. Billing subscription read returned HTTP 403 (Billing Read missing). Resource inventory does not establish remaining quota or zero incremental cost. Fail closed: no temporary Worker or D1 creation until account plan and actual remaining usage are verified. No public preview, active staging overwrite or production change as workaround.

## Independent provider billing
- Observed API response token usage is not independent financial attestation. Existing recovery result is budget: held / authorization: not_granted.
- OpenAI Costs API aggregates by time/project and available group dimensions, not response ID. The documented cancel response can contain usage: null. A prepaid credit receipt is not an attempt-level charge.
- Required evidence: provider-origin final statement or authenticated support confirmation, exact response/attempt linkage, project, execution time/window, currency, final billed cost and finality, verified source provenance, independently reviewed against reservation and rate version. If only aggregate evidence exists, report aggregate reconciliation separately; do not allocate it to individual attempts without independent attribution.
- Missing, ambiguous, delayed, conflicting or mismatched evidence stays unresolved; do not release a hold, debit a wallet, retry a provider or mark cancellation free. Separate finance/security signoff and owner approval remain necessary.
- No new paid API test authorized by this document.

## Final P0
Source-level and local evidence are partial. Hosted candidate authorization/performance, independent provider billing, separate finance/security review, payment integrity and explicit G10 / UMI-012 approval remain open. No production deployment, migration, flag change or activation. No merge approval.
