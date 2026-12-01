# Exa Web Search — opt-in rollout

Exa is a third provider for the existing legacy Web/News search adapter.
The existing Tavily/Brave defaults, V2 routing, kill switch and URL Reader are unchanged.
No automatic provider fallback or paid request is introduced by this change.

## Activation gates

1. Review Exa terms, data retention and regional coverage, update BOR AI privacy disclosures and verify the account credit balance. Starter is not zero-data-retention by default. Never send private conversation history, account identifiers, credentials or full pasted URLs as search queries.
2. Run exact-head CI and verify staging before production. Migration 0030 rebuilds the small aggregate provider counter table, preserving rows; take a backup, verify migration transaction/row counts, and use the existing reviewed migration process. Do not apply automatically.
3. Add EXA_API_KEY as a server-side Worker secret (never in GitHub files or chat). Preserve existing bindings and active URL Reader settings.
4. In a separately approved staging configuration set BOR_WEB_SEARCH_MODE=legacy, SEARCH_PROVIDER=exa, SEARCH_DAILY_ATTEMPT_LIMIT_EXA=4. Exa always requires the D1 budget; missing/invalid limits default to zero. Hard maximum 30 upstream attempts/day. Two attempts are reserved before dispatch and unused attempts refunded.
5. Run one bounded web and one news test; check source URLs, citation IDs, Indonesian relevance, actual account usage and rollback. Keep paid auto-recharge off. Use the existing release gates and binding preservation workflow for production; review its allowlists for new secret/var explicitly, do not bypass them.
6. Roll back by restoring the prior SEARCH_PROVIDER and daily limit configuration. No URL Reader change is needed.

## Provider contract

POST https://api.exa.ai/search; x-api-key; type=lite; up to ten candidates, retrieved highlights only; five displayed sources, existing HTTPS, freshness and diversity rules; news filter uses 30-day publication window. Lite uses indexed content, not live fetching of the destination page. No synthesized Exa answer or additional Contents calls. Existing 15-second timeout and bounded retry/response limits apply. Credits exhausted (402) and rate limiting (429) do not retry.

As documented 2026-12-02: Lite $4 per 1,000 requests (up to ten results), Starter $10 monthly credit balance; 30 attempts/day for 31 days is at most $3.72 of base search cost, excluding other services and subject to provider price changes. Verify price before activation. Existing 30-day freshness exclusion also applies to general searches; evaluate evergreen sources during staging and improve separately if necessary.

References: https://exa.ai/docs/reference/search ; https://exa.ai/pricing ; https://exa.ai/privacy-policy .
