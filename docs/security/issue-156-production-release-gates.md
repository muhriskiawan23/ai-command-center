# Issue #156 — production URL reader release gate

> **Founder policy revision — 2026-12-12 WIB:** See [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606), [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) and [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520#issuecomment-7637314638). Blanket internal independent human security/privacy review and independent billing/finance attestation are **NOT REQUIRED BY INTERNAL POLICY — NOT INDEPENDENTLY ATTESTED**. Rp0 reviewer budget; recruitment stopped. Historical human-review requirements below are superseded only as to reviewer identity/attestation. All technical controls, independently verifiable provider-origin evidence, applicable external audit/legal/contractual obligations, residual-risk acceptance, G10 and exact-candidate founder approval remain mandatory. This does not mark any technical gate PASS or authorize deployment, paid calls, or commercial activation.


Status as of 2026-12-23: **BLOCKED — existing production URL Reader ON (Tavily, maximum 8 URLs/day); upstream SSRF/DNS/TLS/privacy assurance and production egress integration remain unverified. Preserve the existing Reader; do not run the shutdown path or deploy the checked-in OFF baseline as an ordinary release.** The 2026-11-13 private-path proof below is historical evidence from a separate configuration where the production Reader was OFF.

This is a decision and evidence checklist, not approval to expand Reader capability, increase its quota, or treat the existing provider integration as security-certified.

## Current production reconciliation — 2026-12-19 (read-only)

- Authenticated Cloudflare API inspection on 2026-12-23 found Worker `ai-command-center` version **769** receiving **100%** traffic. Its active deployment ID is `eddac27b-7384-403b-9079-7607f6047fb0`, deployed by Wrangler at `2026-12-23T12:46:22Z`, annotated with source commit `73892b58f7593345f0068d36f48ecd717a478129`. The latest settings snapshot exposes **63 bindings**. This deployed commit is older than current `main`; the later `main` change has not been deployed.
- Active version binding metadata: `URL_READER_ENABLED=true`, `URL_READER_PROVIDER=tavily`, `TAVILY_EXTRACT_DAILY_URL_LIMIT=8`; `BOR_VISION_ENABLED=true`, `BOR_IMAGES_ENABLED=false`, and `BOR_VOICE_ENABLED=false`. `EGRESS_PROXY_TOKEN` is present as a secret binding, but there is no `EGRESS_PROXY` service binding. The Tavily API credential is present by secret binding name/type only; its value was not read.
- The active application Worker has an `EGRESS_PROXY_TOKEN` secret binding but **no `EGRESS_PROXY` VPC Service binding**. The code's `createVerifiedLinkFetcher` therefore cannot be established as the live production Reader transport. A separate probe Worker has an `EGRESS_PROXY` VPC Service binding, but that does not make it a binding of the application Worker or prove the live Tavily Extract path uses it.
- Checked-in `main/wrangler.jsonc` still sets `URL_READER_ENABLED=false` and `TAVILY_EXTRACT_DAILY_URL_LIMIT=0`. This configuration drift is release-critical: a routine deployment from main could silently disable the owner's existing Reader. Use only a separately reviewed Reader-preserving release path after exact binding-parity and security gates; no deployment was performed in this audit.
- Public read-only smoke on 2026-12-19: `/api/health?deep=1` returned `ok=true`, database and AI binding checks true; `/api/agents` returned 12 agent descriptors; `/api/plugins/capabilities` exposed `webReading.available=true`, `webReading.enabled=true`, `webReading.externallyVerified=false`, and `webActions.available=false`. Public smoke does not exercise customer authentication, paid extraction, or URL fetching.
- Active Image and Voice flags are both false; Vision is enabled (`BOR_VISION_ENABLED=true`). No inference, Tavily Extract, D1 write/migration, secret read, billing operation, or deployment was performed.
- No hosted origin peer-IP/TLS proof was observed for the currently active direct Tavily Reader. The 2026-11-13 private VPC path test below used a separate Worker and recorded the Reader switch OFF; it cannot be carried forward as proof of the current live path.
- Observability remains disabled. Do not enable persisted logs/traces without a privacy and ingestion-cost review. Do not log raw URLs, query strings, page content, prompts, credentials, or session data.

**Disposition:** preserve the currently running Reader as an owner-directed compatibility constraint, but do not claim it is independently secure or expand its use. Keep #156 open. The safe next engineering action is to complete a Reader-preserving, exact-candidate hosted transport and privacy assessment; if it cannot be completed without a new paid service or provider assurance, record that as externally blocked rather than silently changing production behavior.

## Historical evidence — 2026-11-13

The following section records the earlier private-path proof exactly as it was run; its Reader-OFF state is historical, not the current production state.

## Existing verified evidence

- Read-only Cloudflare audit [run 43007188447](https://github.com/muhriskiawan23/ai-command-center/actions/runs/43007188447) succeeded **only for configured scope**; cloud on-ramps remain **unverified/out of scope**.
- [PR #183](https://github.com/muhriskiawan23/ai-command-center/pull/183) added an isolated socket peer-IP mismatch regression. Container validation [run 43009750420](https://github.com/muhriskiawan23/ai-command-center/actions/runs/43009750420) passed 38/38. This is **not** hosted origin peer-IP or TLS evidence.
- The existing VPC Service binding and Worker secret were verified in [runtime run 43305293141, attempt 2](https://github.com/muhriskiawan23/ai-command-center/actions/runs/43305293141/attempts/2). The deployed production switch remains `URL_READER_ENABLED=false`.
- [13 November runtime evidence](private-egress-runtime-evidence-2026-11-13.md) records the exact commit, bounded checks, successful private path and cleanup. It does not close Gate B or replace Gate C.

## Gate A — owner-approved infrastructure decision (OPEN)

The owner authorized the infrastructure setup and bounded synthetic tests in the current session. Record the outstanding operational decisions: operator/provider, deployment region and data jurisdiction, topology, private ingress, authentication and rotation, outbound firewall policy, operating cost ceiling, incident owner, failure handling and rollback. The current Termux connector is not evidence of long-term availability.

## Gate B — hosted synthetic transport proof (OPEN)

Use a dedicated non-production instance and controlled test DNS/TLS fixtures. Keep request/response content synthetic. Capture a redacted run ID, commit digest, environment ID, selected vetted numeric IP and socket's observed remote IP, original hostname/SNI, certificate verification result, and fail-closed decision. Never record full URLs, query strings, credentials or page bodies in CI artifacts.

| Scenario | Required outcome |
|---|---|
| Public A/AAAA | Selected IP equals observed connected peer; content only accepted after verification |
| Mixed public/private DNS, CNAME loop, rebinding | Denied before unsafe content is accepted |
| Correct original-host TLS SNI and trusted certificate | Accepted with identity verification |
| Wrong-host, expired or untrusted certificate | Denied |
| Redirect to private/metadata address | Denied on revalidation of each hop |
| Timeout, oversized body, abort, proxy outage | Bounded failure; no direct-fetch fallback |
| Missing/invalid proxy authentication | Denied; private ingress cannot be used as open proxy |

Require reviewer to link exact hosted evidence and independently check that the observed peer was captured **at the origin socket**, not inferred from DNS or a Gateway log.



## Manual hosted Sandbox proof runner — integrated 2026-12-23

The manual [BOR AI Sandbox egress proof](../../.github/workflows/sandbox-egress-proof.yml) workflow runs fixed synthetic fixtures on a temporary Worker and a dedicated non-production VPC Service. It is separate from the production application Worker and cannot select the known production VPC Service ID.

Configure the protected GitHub environment `egress-proof-sandbox` before dispatch:

- Secrets: `SANDBOX_EGRESS_CF_ACCOUNT_ID`, `SANDBOX_EGRESS_CF_API_TOKEN`, and `SANDBOX_EGRESS_PROXY_TOKEN`.
- The VPC service is not user-selectable: the proof hardcodes and revalidates the exact existing `bor-ai-railway-egress-staging` service (`01a21ff7-dc23-7963-9bf3-5cb26dbb13c0`, HTTP port 10001, loopback host, exact Cloudflare Tunnel ID). It rejects the production `bor-ai-termux-egress` service and the separate `bor-forge-runner-staging` service. The Worker-to-proxy VPC leg is HTTP over the Cloudflare VPC tunnel; the proof's TLS checks apply to the proxy's outbound origin connections.

The workflow installs pinned Wrangler `4.172.1`, dispatches only from `main`, uses a run-specific temporary Worker, redacts CLI/API diagnostics, and attempts cleanup even when the probe fails. A passing run proves only the fixed synthetic cases it executes; it does not prove the live Tavily Extract path, account-wide egress policy, production origin peer-IP/TLS, vendor SSRF behavior, or privacy/retention obligations. Gate B remains OPEN until the exact run evidence is reviewed.

### Current application-side minimization controls

The checked-in `src/tavily-extract.js` currently:

- Rejects non-public URLs, embedded username/password, sensitive query keys, **all query strings** (including innocuous key names), private-action path patterns and JWT-like path segments; strips fragments before provider submission.
- Sends only eligible URL strings to `https://api.tavily.com/extract`; this direct vendor API call does not traverse the application Worker's VPC egress binding.
- Caps one request at three URLs, uses an 8-second deadline, limits provider response bytes to 1 MB and returned page text to 16,000 characters, and requires the independent D1 daily extraction budget.
- Treats returned page text as untrusted input and avoids returning provider secrets or raw provider errors to the user.

These controls reduce data exposure from URL parameters and bound the application-side request. They do **not** prove that an arbitrary path contains no personal data, do not control Tavily's internal DNS/redirect/TLS behavior, and do not replace account-specific privacy/retention commitments.


## Gate C — evidence-based privacy and retention review (OPEN)

Record responsible reviewer, date, evidence, findings, mitigations, and explicit pass/fail for:

- Requested URL, path, query, redirects and extracted page text through Worker, proxy, AI model, error paths, metrics, and logs.
- Chat history, citations and link metadata in D1, client storage, user exports, user deletion, backups and retention windows.
- Authentication tokens and trace IDs in logs; restricted log access, encryption, short retention and deletion procedure.
- Provider region/jurisdiction, subprocessors, data transfer, incident response and user-facing disclosure.
- Evidence that synthetic tests contain no real user content and CI artifacts redact sensitive fields.

Do not claim independent attestation. Gate remains open until technical evidence and applicable external obligations are satisfied.

## Gate D — controlled release (OPEN)

The owner has already authorized activation conditional on all required security checks passing. That condition is not met by the bounded run alone. After A–C pass, record the evidence and controlled rollout under that authorization. Require narrow allowlisted smoke tests, documented rollback/kill switch, alerting and rate limits, and immediate fail-closed behavior on proxy or policy failure. No automatic activation from a passing CI run.

## Historical live Reader call-path reconciliation — 2026-12-19

The exact deployed Worker version comparison confirms that active version **762** and uploaded inactive version **763** each have 62 bindings and identical binding metadata; 763 has no traffic. Neither version has an `EGRESS_PROXY` service binding. This is binding parity only, not proof that the two versions contain identical application code.

The checked-in call path explains the distinction: in `src/index.js`, both user-supplied external links and search-result page reads call `extractWithTavily(..., { fetcher: env.TAVILY_EXTRACT_FETCHER || fetch })` when `URL_READER_PROVIDER=tavily`. `createVerifiedLinkFetcher(env)` is used by the alternate non-Tavily `readLinks` path. Therefore the currently selected Tavily Extract Reader does **not** traverse the Worker VPC egress adapter. The presence of an `EGRESS_PROXY_TOKEN` secret alone does not change that. Application-side URL validation, a bounded request to Tavily's API, and manual handling of the API response do not prove how Tavily resolves target DNS, follows target redirects, validates destination IPs, or verifies origin TLS.

Public vendor documentation does not close this gap. Tavily's own technical FAQ directs questions about private/internal destinations and redirect-by-redirect SSRF protection to its Trust Center or security support rather than stating a specific guarantee ([FAQ](https://help.tavily.com/articles/4262628172-data-sources-crawling-technical-behavior)). The Trust Center advertises SOC 2 Type II and ISO/IEC 27001:2022 assurance and offers access to reports and further documentation, but the public overview does not establish the exact Extract endpoint behavior required by Gate B ([Trust Center](https://trust.tavily.com/)). The public privacy policy describes broad processing and retention practices; it is not a product-specific API data-processing schedule for the exact Extract request/response path ([Privacy Policy](https://www.tavily.com/privacy)).

**Evidence still required from Tavily, in writing or in controlled Trust Center materials:** (1) SSRF controls for Extract, including A/AAAA and mixed DNS answers, CNAME chains, rebinding, IPv4/IPv6 special-use ranges, every redirect hop, and metadata endpoints; (2) origin TLS hostname/certificate validation; (3) API input/output retention, use for model/service improvement, deletion, subprocessors, processing regions and transfer safeguards; and (4) applicable DPA/security commitments. A SOC 2 or ISO certificate alone is not a substitute for these endpoint-specific answers.

No Tavily Extract request, credential access, paid call, production change, D1 write, or deployment was performed during this reconciliation.

**Current decision: NO-GO for expanding or changing the Reader's security posture.** Keep Issue #156 open. In accordance with the owner's explicit compatibility direction, preserve the already-running Tavily Reader at its existing maximum of 8 URLs/day; do not shut it down and do not claim it is independently security-verified. Do not deploy an ordinary checked-in OFF baseline. Any future release must use the reviewed exact-active-snapshot preservation path, pass candidate binding parity and runtime checks, and avoid feature, quota, billing, migration or paid-smoke changes.


## Current live Reader and vendor privacy reconciliation — 2026-12-23

A fresh read-only Cloudflare inspection supersedes the version numbers in the historical section above:

- Active application Worker: version **769**, **100%** traffic; deployment ID `eddac27b-7384-403b-9079-7607f6047fb0`; deployment source commit `73892b58f7593345f0068d36f48ecd717a478129`; 63 binding entries. The deployed source is older than current `main`.
- Active binding state: `URL_READER_ENABLED=true`, `URL_READER_PROVIDER=tavily`, `TAVILY_EXTRACT_DAILY_URL_LIMIT=8`; `EGRESS_PROXY_TOKEN` exists but the application Worker has no `EGRESS_PROXY` service binding. Vision is true; Images and Voice are false.
- The checked-in `wrangler.jsonc` remains a fail-closed candidate baseline (`URL_READER_ENABLED=false`, Extract limit `0`). Do not deploy it as a normal configuration replacement; preserve the active production snapshot under the existing release gate.

### Tavily public vendor evidence reviewed

Sources reviewed on 2026-12-23:

- [Tavily Privacy Policy](https://www.tavily.com/privacy), last updated 2025-11-24: for Platform use, Tavily collects query data and uploaded documents to retrieve web content. Unless otherwise specified in the contract, it may use certain portions of query data to improve future responses. The policy describes retention criteria for personal information and states that limited cases may share query data with third-party search index providers. This is not an API-specific zero-retention commitment for BOR AI's current account.
- [Tavily DPA, GDPR and security documentation](https://help.tavily.com/articles/8202749643-gdpr-dpa-security-documentation), last updated 2026-11-04: a DPA is offered to Enterprise customers and self-serve customers subject to GDPR; infrastructure is primarily in the United States, and an EU data region may be Enterprise-only. The public page points customers to the current subprocessor list and Trust Center. No executed DPA, account-specific zero-retention setting, or region commitment has been evidenced for BOR AI.
- [Tavily Platform Terms](https://www.tavily.com/terms), last updated 2026-05-04, §§2, 3.2, 3.4 and 3.5: the API may be integrated with Customer Applications, but the API itself may not be transferred/resold; the customer is responsible for end-user privacy notices and required consent, and for the terms governing third-party end users. Obtain written confirmation that BOR AI's exact customer-facing SaaS use, plan and Order Form are covered.
- [Tavily permitted-use FAQ](https://help.tavily.com/articles/5880393096-permitted-use-customer-applications), last updated 2026-11-02, says customer-facing commercial applications are permitted when the API key remains server-side and users are not given direct API access. Retain this FAQ together with the governing Order Form; resolve any ambiguity against the signed contract, not an FAQ alone.
- [Tavily output retention FAQ](https://help.tavily.com/articles/1612400809-storing-caching-retaining-output), last updated 2026-12-20, says API outputs may be stored long-term without a Tavily-imposed maximum retention period, but underlying page content remains owned by publishers and customer use must respect their rights. This governs BOR AI's storage of output; it does **not** establish Tavily's retention period for Customer Input/query data.
- [Tavily data-source and SSRF FAQ](https://help.tavily.com/articles/4262628172-data-sources-crawling-technical-behavior), last updated 2026-11-08, directs questions about private/internal destinations and redirect-by-redirect SSRF controls to its Trust Center or security team. It does not itself prove Extract's DNS, redirect, IP-range or origin TLS behavior.

### Current application-side minimization controls

The checked-in `src/tavily-extract.js` currently:

- Rejects non-public URLs, embedded username/password, sensitive query keys, **all query strings** (including innocuous key names), private-action path patterns and JWT-like path segments; strips fragments before provider submission.
- Sends only eligible URL strings to `https://api.tavily.com/extract`; this direct vendor API call does not traverse the application Worker's VPC egress binding.
- Caps one request at three URLs, uses an 8-second deadline, limits provider response bytes to 1 MB and returned page text to 16,000 characters, and requires the independent D1 daily extraction budget.
- Treats returned page text as untrusted input and avoids returning provider secrets or raw provider errors to the user.

These controls reduce data exposure from URL parameters and bound the application-side request. They do **not** prove that an arbitrary path contains no personal data, do not control Tavily's internal DNS/redirect/TLS behavior, and do not replace account-specific privacy/retention commitments.

### Required Gate C evidence before production release

1. Obtain and review the applicable signed Tavily Order Form/terms and DPA (if applicable), including the exact account, API plan, customer-facing SaaS usage, query-data improvement use, retention/deletion, subprocessors, processing locations, cross-border safeguards, incident notice and support commitments.
2. Obtain written account-specific confirmation of whether zero query retention is enabled for the exact Extract/Search API key and endpoint. Do not infer ZDR from marketing statements, another product's EU endpoint, or a generic security page.
3. Obtain endpoint-specific written SSRF and TLS evidence for Extract: A/AAAA and mixed DNS, CNAME/rebinding, special-use IPs, every redirect hop, metadata destinations, original-host SNI and certificate validation.
4. Complete Indonesian PDP Law and cross-border processing assessment with qualified local counsel; update BOR AI's end-user privacy notice and consent wording as required. No legal compliance claim is made here.
5. Record the source version, reviewer, decision, evidence references, and any residual risks. Public SOC 2/ISO claims alone do not close these product-specific gates.

**Decision remains NO-GO for expanding the Reader or changing production security posture.** Keep the existing owner-directed Tavily Reader at its current 8-URL/day cap as a compatibility constraint; do not claim it is independently verified. Gate B hosted Sandbox transport proof and Gate C vendor/privacy review remain OPEN. No provider call, credential read, production setting change, D1 write, or deployment was performed during this review.
