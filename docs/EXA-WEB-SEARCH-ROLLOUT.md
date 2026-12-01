# Exa Web Search — opt-in rollout

Exa is an opt-in provider for the legacy Web/News adapter and a new, separately selected tiered mode that reuses the V2 public-query classifier and normal cited answer composition. Existing legacy defaults, V2 OpenAI/Google routing, kill switch, and URL Reader settings remain unchanged when the new mode is not selected. No deployment or paid request is part of this PR.

## Approved tier policy and current implementation boundary

| Tier | Daily combined ceiling | Eligible providers |
| --- | ---: | --- |
| Guest | 3 | Exa |
| Free (verified sign-in) | 10 | Exa, Tavily |
| Basic | 30 | Tavily, OpenAI, Google |
| Pro | 100 | Tavily, OpenAI, Google |

Only Guest and Free are currently connected to tiered chat. Basic/Pro are policy definitions, not live entitlements; the billing shadow cannot authorize paid plans. Do not enable a paid tier until a verified commercial entitlement resolver, per-provider cost limits, and regression tests exist. Do not treat the approved daily ceiling as guaranteed capacity.

A durable daily subject counter and separate Exa attempt pools protect the 1/3 Guest and 2/3 Free shares; reset at UTC midnight (07:00 WIB). Each admitted provider search, including a fallback search, consumes a unit of the combined ceiling; retry attempts are bounded separately. The existing global provider attempt ledger remains mandatory. Guest cannot fall back to Tavily or paid providers. Free uses Exa first for general search and Tavily first for news, with bounded fallback on explicitly permitted local budget or empty-evidence outcomes; no fallback on authorization, permission, malformed response, upstream rate-limit, or database admission errors. Strict city-only jobs are not supported by this initial snippet route. The destination pages are not automatically fetched in tiered mode. The main model composes from snippets, and existing citation validation runs before the response is returned.

## Activation gates

1. Review Exa terms, data retention and regional coverage, update BOR AI privacy disclosures and verify the account credit balance. Starter is not zero-data-retention by default. Never send private conversation history, account identifiers, credentials or full pasted URLs as search queries.
2. Run exact-head CI and verify staging before production. Migration 0030 rebuilds the small aggregate provider counter table, preserving rows; take a backup, verify migration transaction/row counts, and use the existing reviewed migration process. Do not apply automatically.
3. Add EXA_API_KEY as a server-side Worker secret (never in GitHub files or chat). Preserve existing bindings and active URL Reader settings.
4. In separately approved staging, keep existing bindings and use BOR_WEB_SEARCH_MODE=tiered, with explicit SEARCH_DAILY_ATTEMPT_LIMIT_EXA and SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY and an existing approved USAGE_SALT of at least 16 characters. Exa has a hard ceiling of 30 upstream attempts/day; the initial split at that ceiling is 10 Guest and 20 Free. Two attempts are reserved before dispatch and unused attempts refunded. Small budgets may leave fewer than two attempts in a tier pool, in which case that pool denies searches. Do not increase budget merely to satisfy a smoke test. Legacy Exa is still independently selectable through SEARCH_PROVIDER=exa with mode=legacy.
5. Run one bounded web and one news test; check source URLs, citation IDs, Indonesian relevance, actual account usage and rollback. Keep paid auto-recharge off. Use the existing release gates and binding preservation workflow for production; review its allowlists for new secret/var explicitly, do not bypass them.
6. Roll back by restoring the prior BOR_WEB_SEARCH_MODE, SEARCH_PROVIDER and daily limit configuration. No URL Reader change is needed.

## Provider contract

POST https://api.exa.ai/search; x-api-key; type=lite; up to ten candidates, retrieved highlights only; five displayed sources, existing HTTPS, freshness and diversity rules; news filter uses 30-day publication window. Lite uses indexed content, not live fetching of the destination page. No synthesized Exa answer or additional Contents calls. Existing 15-second timeout and bounded retry/response limits apply. Credits exhausted (402) and rate limiting (429) do not retry.

As documented 2026-12-02: Lite $4 per 1,000 requests (up to ten results), Starter $10 monthly credit balance; 30 attempts/day for 31 days is at most $3.72 of base search cost, excluding other services and subject to provider price changes. Verify price before activation. Existing 30-day freshness exclusion also applies to general searches; evaluate evergreen sources during staging and improve separately if necessary.

References: https://exa.ai/docs/reference/search ; https://exa.ai/pricing ; https://exa.ai/privacy-policy .
