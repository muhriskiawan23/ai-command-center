# DOKU credit cost candidate (offline, not a live tariff)

The catalog already allocates USD 1.00 of provider budget for Basic (1,000 credits) and USD 2.50 for Pro (2,500 credits). Both imply USD 0.001 of model cost per credit; this is a cost-budget unit, not the sale price or a promise of one message per credit. Do not change the catalog or enable debits without owner approval.

Source: src/doku-plan-catalog.js. Default model rates match the repository's text-inference-budget.js and the official Cloudflare documentation verified 2026-12-27: https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/ ($0.293 / million input tokens; $2.253 / million output tokens). DOKU standard published VA fee is Rp4,000 before tax, not a verified merchant contract: https://www.doku.com/blog/pahami-peluang-pertumbuhan-bisnis-dengan-doku-payment-gateway.

| Illustrative input / output tokens | Model cost (USD) | Candidate credits |
| --- | ---: | ---: |
| 1,000 / 300 | 0.000969 | 1 |
| 4,000 / 1,500 | 0.004552 | 5 |
| 8,000 / 2,500 | 0.007977 | 8 |

Rates and actual token bounds are inputs to the pure quote module. No production, API dispatch, DB write, customer credit debit, or payment is performed. Illustrations are not live measured token distributions. Multi-agent, provider retries, search, vision, attachments, and other paid routes require separate accounting.

Before live integration:
- Owner approve a versioned tariff, minimum charge, customer disclosures, and policy on failed/ambiguous requests; review Free vs paid limits.
- Enable isolated staging provider bindings and an explicit small global provider budget only after separate authorization; current generated staging config has no AI binding.
- Reserve the upper-bound cost before dispatch; settle using authenticated bounded provider usage, not inferred token counts. Existing DOKU resolution can only settle the entire hold or release it; partial settlement requires a backward-compatible migration and proof that retries/replayed receipts cannot double charge.
- Confirm actual provider usage receipt shape in staging and reconcile unknown outcomes; no live charges merely for a simulated quote.
- Run end-to-end tests for concurrency, exhaustion, rollover, refund/revocation, and failed dispatch. Keep DANA/production independent.
