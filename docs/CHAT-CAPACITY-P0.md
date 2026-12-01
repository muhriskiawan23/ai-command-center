# P0 — Fair chat capacity and truthful usage

## Incident and scope

A new signed-in account showed 0/150 daily units but could not chat because both independent shared text-inference reservation budgets were nearly exhausted. Account usage and provider reservations are different counters. A failed turn refunds account units but retains uncertain provider cost. This PR starts the correction; it does not increase budgets or grant paid entitlements.

## Product contract

- Guest: one active conversation without login or permanent history; do not show a numeric guest allowance. Give distinct browser sessions a fair opportunity even on a shared network, with an independent network abuse guard. Do not use an unsigned client identifier as a trusted entitlement.
- Free: authenticated account-specific quota and a protected opportunity to submit ordinary chat, within approved capacity.
- Basic/Pro: use verified commercial entitlements only; reserve capacity separately from Guest/Free. Billing shadow is not entitlement.
- A displayed daily unit ceiling is not a promise of provider availability. Show account allowance and shared capacity separately; never show internal monetary counters or another account's usage. Failed turns must not consume account units. Preserve existing reset at UTC midnight (07:00 WIB).
- Degrade to simpler supported model/profile before refusing ordinary chat, only when already authorized, independently metered and within approved provider budgets. No fallback to unauthorized providers or credentials; no bypass of provider denials, safety, or platform limits.
- No automatic budget increase, new keys, new paid infrastructure, deletion of counters, or reset of an exhausted cost ledger.

## Next implementation gates

1. Measure actual per-turn input/output and provider charges on authorized fixtures. Keep worst-case reservations before dispatch; release excess only with authoritative, validated usage and atomic idempotent settlement. Unknown charges stay reserved.
2. Design durable account/session admission plus tier-protected capacity within each provider ceiling, separating first-use and repeat-use opportunities. Use signed server-issued guest sessions and secondary IP abuse limits. Preserve anonymity and avoid storing raw IP or device fingerprint.
3. Route ordinary chat, expensive tools, image processing, retries and multi-agent workloads through reviewed admissions. Prevent high-cost workloads from draining protected ordinary-chat capacity. Use the cheapest permitted adequate profile without silently changing the approved main model.
4. Determine supportable concurrent active population and daily allowances from measured cost and approved budget. If projected capacity is insufficient, reduce optional workload or request explicit budget approval; never invent guaranteed unlimited service.
5. Simulate four guest browsers on one network, new and returning accounts, 1,000 distinct active accounts, abusive session churn, concurrent retries, both provider caps exhausted, reset boundaries, entitlement forgery and storage outage. Assert no budget overspend and no false remaining-capacity promise. Test recovery without duplicate chat or quota charges.
6. Verify exact-head CI, isolated staging, browser regression and rollback before any production change.

## Current candidate boundary

The usage endpoint provides a coarse, read-only capacity status from the existing counters and conservative minimum reservation floors. It does not guarantee that a particular prompt can be admitted, nor implement fairness, metered settlement or new capacity. Guest numeric display is hidden in the usage panel, not a removal of server-side quotas. Existing global safeguards and provider routing are unchanged. No production deployment is included.


## Owner-approved feature isolation

Keep distinct per-user/per-feature counters for normal chat, advanced reasoning, web search, image generation, vision/file analysis and voice. A feature ceiling must not independently block an ordinary chat turn. Guest sees no numeric allowance; signed-in users see truthful limits. A fallback must use a supported, authorized mode and cannot bypass budget exhaustion, safety, or provider denial. The initial opt-in multi-agent pilot uses BOR_SEPARATE_MULTI_AGENT_QUOTA=true with explicit BOR_MULTI_AGENT_DAILY_LIMIT_USER/GUEST; absent/invalid caps disable multi-agent in that mode. It keeps the weighted global charge, does not change the default path, and is not yet the complete reasoning quota or the full feature isolation system. Existing Guest identity is still IP-based until a signed-session design is implemented. No cap values are approved for release yet.


## Additional model candidates — Groq free-tier evaluation (2026-12-02)

Owner approved evaluating OpenAI GPT-OSS 20B and 120B hosted by Groq, without replacing the primary model. Candidate model identifiers: openai/gpt-oss-20b (standard chat/fallback), openai/gpt-oss-120b (advanced reasoning). No new provider key, paid plan, live requests or deployment is authorized by this selection alone.

Published free-tier ceilings for each listed model: 30 requests/minute, 1,000 requests/day, 8,000 tokens/minute, 200,000 tokens/day. These are provider organization limits, not user allowances; verify actual account/model sharing and all applicable limits before activation. At 1,000 counted tokens per inference the daily token cap permits at most about 200 inferences per model, before retries and other usage; at 2,000 tokens it permits about 100. Do not assume additive capacity until account-specific limits are verified. Respect 429 and Retry-After without quota evasion. Keep explicit independent local request/token ceilings and protected first-use capacity, and account for prompt/history, reasoning/output tokens and failed or uncertain attempts. No automatic upgrades or paid fallback. Disable on missing configuration, unavailable quota store, or provider access denial. Never send credentials or sensitive attachments to this candidate. Use synthetic fixtures first, verify data controls (including zero data retention eligibility/configuration), applicable age and end-user obligations, and free-plan terms for the intended application before any user traffic. Compare Indonesian response quality, instruction following, safety, arithmetic, latency, and actual counted tokens before setting per-tier allowances. Preserve the existing safety and cost guards and release gates. Candidate selection is not an implemented or active integration.

Official references:
- https://console.groq.com/docs/rate-limits
- https://console.groq.com/docs/model/openai/gpt-oss-20b
- https://console.groq.com/docs/model/openai/gpt-oss-120b
- https://console.groq.com/docs/legal/services-agreement
- https://console.groq.com/docs/your-data
- https://console.groq.com/docs/billing-faqs


## Web-chat admission candidate

The opt-in BOR_FAIR_CHAT_ADMISSION gate now runs after existing account quota and history checks and before external dispatch in /api/chat. Separate explicit GUEST/USER ATTEMPTS and FIRST values (BOR_FAIR_<scope>_ATTEMPTS/FIRST) are required along with the usage salt. No deployment defaults are set. A single atomic statement protects first *attempts*, not guaranteed successful answers; attempt records are retained on failure while account units follow existing refund handling. The new ledger is pseudonymous and shares existing daily_usage retention. The old provider money ceilings, weighted global counter, other API routes, and existing guest IP identity are unchanged; they can still constrain availability. This is not yet a protected provider-budget allocation, successful-turn guarantee, signed guest identity, paid-tier support or production-ready solution. Before activation verify bounded SQL performance/D1 limits, actual whole-turn provider allocations, concurrent idempotency, settlement, and full browser regression. The source-write inventory pins the additional SQL site without enabling recovery cutover.


## Groq evaluation readiness (read-only inventory)

Production ai-command-center and bor-ai-luna-staging Worker settings were checked: neither has a GROQ_API_KEY secret binding or another GROQ-named binding. The evaluation adapter remains disconnected from runtime chat. No live API request or key creation was performed. The account's actual free-plan limits, data policy, access and quality remain unverified. The adapter now reserves daily/minute requests and tokens in a single SQL statement: local quota denials leave all counters unchanged; dispatch attempts retain their reservations. CI and independent provider validation are still required. Do not activate Groq merely because the synthetic tests pass.


## Signed guest web-chat pilot
The candidate uses a host-only Secure HttpOnly SameSite cookie signed with a dedicated secret, expiring at the UTC day boundary. POST /api/guest/session is same-origin and issuance is capped per daily pseudonymous network. Web chat and usage lookups validate the signed identity; vision uses the corresponding guest subject. The original network request limiter and global/provider guards remain active. Guest daily network usage has an additional explicit ceiling. The feature is disabled by default, no real secret or cap values have been provisioned. The client requests a session before chat and usage. Four-browser tests use synthetic cookies on one network. This is browser identity, not hardware identity: clearing cookies, proxies and shared networks remain abuse/availability concerns. No claims of full feature isolation, paid entitlements, provider budget protection, or production readiness. Test concurrent minting, cookie expiry, mobile browser behavior, additional multi-agent network charges, and legacy API paths before activation. No new API provider key is required for this work.

## Separate attachment quota candidate
BOR_SEPARATE_ATTACHMENT_QUOTA=true routes file/PDF/Word/presentation/spreadsheet/OCR turns to a separate explicit BOR_FILE_DAILY_LIMIT_USER/GUEST quota. Vision uses its existing per-identity/global vision allowance without charging the normal chat allowance. Existing weighted global/network charges and provider cost guards remain. Failed turns follow existing refund paths. Signed-in usage includes file and vision counters. No production cap values approved; absent file limits disable file requests in the opt-in mode. Search, URL reading, voice, image generation, true provider budget fairness and paid tier entitlements still require separate work. This does not change legacy behavior when the flag is off. Test exact-head CI and Vision/guest integration before activation.

## Provider budget pool candidate
BOR_TEXT_PROVIDER_POOLS_ENABLED=true partitions each existing Workers AI and Luna monetary ceiling into GUEST, USER and OTHER using explicit BOR_WORKERS_TEXT_POOL_<scope> and BOR_LUNA_TEXT_POOL_<scope> USD decimal values. Sum must not exceed the existing provider cap. One SQL statement reserves both the existing global counter and its partition; failed reservations leave both unchanged. Existing spend remains counted. Server-side ordinary coordinator requests use the respective Guest/User pool; attachments, multi-agent, explicit research, link reading, non-default Workers model and tool calls use Other. In the opt-in mode the Workers search classifier also uses the Other wrapper; optional Luna enhanced reasoning is disabled in ordinary pools. Other routes use Other by default. No automatic borrowing, new spending, paid entitlements or approved production pool values. These are conservative workload partitions, not a successful-turn guarantee: existing usage, cost estimation, retry counts, other provider paths and upstream limits can still constrain availability. V2 classification and final text may use separate pools. This does not yet allocate first-use money per identity, reconcile actual token receipts or prove all external provider paths are covered; keep disabled pending review, exact-head CI, staging and capacity measurement. Synthetic test allocations are not release configuration.


## Per-identity protected provider admission candidate
With both BOR_TEXT_PROVIDER_POOLS_ENABLED and BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED set to true, the ordinary Guest/User pools require explicit FIRST_COUNT, FIRST_USD and ACCOUNT_USD suffixes under each provider/scope pool prefix. The first-count times first-call maximum must fit inside that existing partition. The account cap must be at least the first-call cap and no greater than the partition. The existing global and partition ledgers plus a daily salted pseudonymous account counter are reserved in one SQL statement. Repeated calls cannot spend the headroom allocated to unseen identities. Denied calls do not consume reservations; uncertain dispatched calls retain them. Identity is derived from server-validated usage, not a client-supplied plan. These are per-provider first-call and account budget guards, not guaranteed complete responses, nor combined cross-provider credit settlement. Prior unpartitioned spend, large prompts, retry calls, network/global limits and provider outages can still prevent service. Activate only after complete day-boundary and actual-cost capacity validation, approved values, signed guest rollout, privacy review and exact-head regression. No production values or spending increase approved.

## Local budget exhaustion fallback regression
The Workers-first path recognizes a genuine TextInferenceBudgetError with reason exhausted and may try the existing, independently metered Luna fallback once per request. Invalid quota configuration or failed storage remains ineligible. This does not raise any provider, pool or per-account ceiling. New mocked-provider/SQLite regression covers two accounts, exhaustion of both provider allocations, no counter change on denial and failure closed on invalid configuration. No real inference or deployment; exact-head CI and staging remain necessary.

## Measured text reservation settlement candidate (disabled by default)

With provider pools enabled, the separately opt-in BOR_WORKERS_TEXT_SETTLEMENT_ENABLED and BOR_LUNA_TEXT_SETTLEMENT_ENABLED flags track ordinary text calls using an internal one-use marker in daily_usage. The marker is inserted atomically with the provider, partition and optional account reservations; no extra API or migration is required for this candidate. Settlement uses the original reservation day and a single guarded SQL update that consumes the marker and releases excess reservation from every charged counter or none. Duplicate settlement and missing rows do not release capacity. The actual charge is rounded up using the existing configured-in-code rate, only after an exact model match, nonempty provider response ID and consistent integer prompt/completion/total token usage within the reserved bounds. No cache discount is assumed. Missing or unsupported receipts, failure, timeout, cancellation and unverified usage retain the full reservation. Tools, vision, streaming and special workloads are excluded; zero-cost settlement is not supported. A successful provider answer is not discarded if settlement fails. No flags, budgets, secrets, or production configuration are changed here.

Release blockers: verify actual authorized provider billing rates and receipt schemas (including model aliases, reasoning token accounting, Workers AI neuron pricing and actual billable units), supported D1 SQL behavior and cost, concurrent workload/row retention and reset behavior, exact-head CI, staging and mobile/browser regression. The synthetic tests are not proof of live billing accuracy. Do not enable either settlement flag before these gates pass. No new paid requests, production database modifications or provider keys were made by this patch.
