# UMI-001/003 — OpenAI-first inventory and catalog snapshot

2026-12-04 WIB. Candidate-only, no live dispatch. Source: https://developers.openai.com/api/docs/models and https://developers.openai.com/api/docs/pricing (verify before any activation).

## Source audit
Existing src/model-gateway.js selects a Workers AI baseline; src/text-provider-failover.js wraps that route with the Luna Chat Completions integration and integer micro-USD text caps. Current Luna standard rates in source agree with public snapshot. Web Search V2 separately uses Responses. These overlapping routing layers must be reconciled before introducing a unified gateway; do not route around existing provider reservations or lose streaming/cancellation/receipts.

Production configuration read-back: Luna-primary and backup enabled, existing text and search credentials present by name, Workers AI bound, voice and image generation disabled, vision enabled, tiered search configured. Separate Luna staging has existing text and search credential names and search disabled. Full-app V3 staging has no provider API secrets and remains intentionally no-spend; still has AI binding pending #519. No secret values read, no provider call, no entitlement or balance verified.

## Proposed catalog
Four public text candidates: Luna, Terra, Sol, Astra. Rates snapshot only, all entries unverified for activation. Existing historical Luna/Sol evidence is not proof of current account entitlement for every candidate. Studio should evaluate current GPT-Image-2.6 Flare/Sunburst rather than retired chatgpt-image-latest. Realtime and embedding candidates require separate capability and tariff review. No additional provider key requested until existing project scopes and required endpoint permissions are established.

## Gate
Owner verifies GitHub required checks if unavailable through connector; preserve canonical E2E. For model access, prefer existing staging OpenAI project and metadata-only listing/permission check through approved runtime; do not reveal raw keys, create redundant credentials or run paid inference. Any paid benchmark requires a separately bounded authorization. All new routing stays disabled until exact model eligibility, measured quality, data policy and cost admission pass. Use separate least-privilege project credentials where isolation requires them. No new payment or production activation.

The estimator is deliberately text-only, excludes cache and tool charges and is not a billing engine. No runtime imports. Do not use the catalog as permission to run a model.
