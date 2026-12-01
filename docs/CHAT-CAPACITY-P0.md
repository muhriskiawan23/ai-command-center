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
