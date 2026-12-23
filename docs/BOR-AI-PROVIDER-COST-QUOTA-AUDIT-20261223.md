# BOR AI — production provider cost and quota audit

**Snapshot:** 2026-12-23 (read-only)  
**Production Worker:** `ai-command-center`, version 769, 100% traffic  
**Deployed source:** `73892b58f7593345f0068d36f48ecd717a478129`  
**Reviewed main:** `9fe1938b80fc6b0513e4ef503f661c000d8da172`  
**Decision:** **TECHNICAL CAPS ACTIVE; MEASURED-COST / INVOICE RECONCILIATION NOT ACCEPTED**

No secret values were requested. The Worker Settings API returned only binding names/types and plain-text configuration. No provider request, D1 mutation, budget change, payment operation or deployment was performed.

## 1. Active production caps

| Surface | Observed configuration | Interpretation |
|---|---:|---|
| Workers AI text | `BOR_TEXT_AI_DAILY_USD_LIMIT=0.15` | Estimated global daily reservation ceiling for the metered text path. |
| OpenAI Luna text route | enabled; `BOR_TEXT_LUNA_PRIMARY=true`; `BOR_TEXT_BACKUP_DAILY_USD_LIMIT=0.15` | Separate global daily estimated budget for the Luna route. |
| Plugin tools | `BOR_PLUGIN_TOOL_DAILY_USD_LIMIT=0.10`; GitHub chat tools enabled | Daily technical ceiling; not a customer debit or invoice reconciliation. |
| Search | tiered mode; shared budget enabled; Exa enabled; Exa attempt cap 30/day; Tavily attempt cap 12/day | Layered attempt and user-turn quotas, not provider monetary invoice evidence. |
| Web Search allowance | `780000` micro-USD/day and `1300000` micro-USD/month | Free-quota profile values: USD 0.78/day and USD 1.30/month. |
| Search calls | 3 user calls/day; 1 guest turn/day; owner OpenAI fallback unit parameter 260000 micro-USD | The OpenAI fallback unit parameter is USD 0.26; this does not prove the separate fallback route is enabled. |
| Tavily URL Extract | enabled; maximum 8 URLs/day | D1 attempt reservation, not verified Tavily invoice cost. |
| Vision | enabled; 40 global / 8 user / 2 guest per day | Separate bounded Vision usage quota. |
| GPT-OSS | disabled; configured ceiling USD 0.25/day | No active GPT-OSS inference route is evidenced by this flag. |
| Image generation | disabled | No image-generation spend permitted by this flag. |
| Voice | disabled | No voice-generation/transcription spend permitted by this flag. |

The Free quota profile is versioned as `free-quota-v1`; the Worker resolves it to fixed daily call, search, attachment, reasoning and Vision limits. The profile is not a paid subscription entitlement or a price approval.

## 2. Metering implementation versus production activation

Current source implements integer micro-USD arithmetic and several bounded admission paths:

- `src/credit-metering.js` uses integer micro-USD and rounds provider cost upward. It is a pure calculation module; it does not itself create a customer debit or authenticate a provider invoice.
- `src/text-inference-budget.js` estimates primary Workers AI text cost using serialized message bytes plus a template allowance and maximum output tokens, then reserves against the configured daily budget.
- `src/text-provider-failover.js` reserves an estimated Luna amount before the OpenAI request; ambiguous provider failures conservatively retain the reservation.
- `src/provider-budget-pools.js` supports provider, guest/user and account pools. However, the production settings snapshot does not contain `BOR_TEXT_PROVIDER_POOLS_ENABLED`; the code therefore follows its legacy global-counter path, not the partitioned provider-pool path.
- `src/provider-usage-receipt.js` can validate measured text usage and release unused reservation. Production settings do not contain `BOR_WORKERS_TEXT_SETTLEMENT_ENABLED` or `BOR_LUNA_TEXT_SETTLEMENT_ENABLED`; the corresponding measured-receipt settlement paths are not enabled by the observed config.
- `src/tavily-extract.js` reserves URL attempts and retains the allowance after uncertain provider outcomes. This is a quota fence, not a provider invoice meter.
- `src/company-provider-cost-reconciliation.js` deliberately returns `complete:false` and requires independent coverage evidence.
- `src/billing-synthetic-reconciliation.js` is offline/synthetic and explicitly reports `providerInvoiceVerified:false` and `financialActionAuthorized:false`.

### Rate snapshots in source

The reviewed main source contains the following hardcoded rate pairs, expressed as micro-USD per million tokens:

| Path | Input | Output |
|---|---:|---:|
| Default Workers AI text model | 293,000 | 2,253,000 |
| GPT-OSS | 350,000 | 750,000 |
| Vision model | 100,000 | 300,000 |
| Luna OpenAI text backup | 100,000 | 500,000 |

These are implementation rate snapshots, not verified account-specific invoices or a current provider tariff attestation. Do not change them or infer actual provider spend without matching provider usage and invoice evidence.

## 3. What is not proven

1. Actual provider invoices / billable usage for the same billing periods and accounts.
2. Per-request measured-cost coverage for every text, Vision, search, Tavily Extract, plugin, image, voice, embedding, Agent and Forge operation.
3. Provider-account partitioning and measured receipt settlement are enabled in production.
4. A complete independent inventory proving no usage attempt bypassed the reservation adapters.
5. Customer credit issuance, per-user subscription debit, real-money settlement or a reconciled company ledger. These remain outside this technical cap audit.
6. Full cost attribution for retries, multi-agent orchestration, ambiguous timeouts, cached usage, search credits, image/audio units and external tools.
7. Alerts, anomaly response, emergency stop drills and verified recovery of outstanding reservations.

A configured ceiling is not a provider invoice, and a reserved estimate is not the same as an actual charge. The system currently has useful preventive caps, but actual cost completeness and invoice reconciliation remain open.

## 4. Release and scope boundaries

- `BOR_REQUIRE_USAGE_BINDINGS=true` and the production D1 binding are present; the application is intended to fail closed when usage storage is unavailable.
- Compact production Core config v1 leaves deferred dispatch controls false, including strict provider dispatch, durable chat admission, OpenAI recovery and Forge staging. OpenAI Agent dispatch remains default-off.
- The production Worker source is 14 commits behind reviewed main. The latest source changes are not deployed.
- Payment gateway, checkout, customer credit grants, paid subscriptions, price changes and commercial billing activation are excluded from this audit and remain deferred.
- No production settings, secret values, D1 rows, provider accounts or Worker deployments were modified.

## 5. Next technical work

1. Preserve existing global caps; do not increase any limit.
2. Produce a per-capability dispatch inventory and prove each external call is behind its intended reservation gate.
3. In an explicitly authorized isolated no-spend test, validate measured provider response shapes and receipt settlement using synthetic fixtures only. Do not make paid calls under this document.
4. Keep unknown/timeout reservations held; do not release them on estimated zero usage.
5. Obtain provider-controlled invoice/usage evidence and independently reconcile it before claiming actual cost coverage.
6. Only after a separate review, design migration from global counters to provider/account pools and measured receipts. Do not enable flags or apply schema changes to production here.

**Overall:** cost caps are partially active and useful, but provider-cost metering, complete coverage and invoice reconciliation are **NOT ACCEPTED**. No paid activation or production release authorization is implied.
