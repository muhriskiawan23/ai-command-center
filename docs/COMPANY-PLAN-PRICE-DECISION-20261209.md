# Pricing decision candidate — 2026-12-09

Recommendation: Basic USD 3.99/month, Pro USD 9.99/month, 500 and 2,000 draft credits, respectively. Maximum cost-equivalent allowance $0.50 and $2.00 per term. Not a published or approved price. No payment, deployment, or paid inference.

## Expanded sensitivity matrix
810 cases: five price pairs; six paid customer counts (10,25,50,100,1000,10000); three mixes (0/50/100% Pro, floor fractional Pro count); three Free-to-paid ratios (0/2/5); three cost profiles from company-plan-cost-stress (aggregate percentage reserves rounded up in cents, rather than separate micro-USD amounts). All paid allowance redeemed, no free-tier subsidy. Results are estimates, not invoices. Normal fee/reserve 8%, AI 1x, fixed $25, Basic/Pro ops $0.25/$0.60 and Free $0.05. Stress/extreme fee/reserve/tax sensitivity 27%, AI 1.25x/2x, fixed $50, Basic/Pro ops $0.50/$1.20 and Free $0.10. Tax sensitivity not an asserted legal tax rate. Fee, tax and contingency are reserved cash, not necessarily expenses.

|Basic cents|Pro cents|All nonnegative|Total|Bounded nonnegative (>=50 paid and <=2 Free per paid)|Bounded total|Worst 50 paid, bounded, cents|
|---:|---:|---:|---:|---:|---:|---:|
199|699|69|162|42|72|-6487
299|899|116|162|67|72|-2587
349|899|122|162|71|72|-762
399|999|132|162|72|72|1063
449|1099|138|162|72|72|2888

Selected price, 50% Pro, two Free per paid; all figures cents:
|Paid|Profile|Gross|Provider stress cost|Residual after all modeled reserves|
|---:|---|---:|---:|---:|
10|normal|6990|1250|2155
10|stress|6990|1563|-2511
10|extreme|6990|2500|-3448
25|normal|17175|3050|8956
25|stress|17175|3813|1134
25|extreme|17175|6100|-1153
50|normal|34950|6250|20779
50|stress|34950|7813|7450
50|extreme|34950|12500|2763
100|normal|69900|12500|44058
100|stress|69900|15625|19902
100|extreme|69900|25000|10527

All three sampled mixes break even at >=42 paid under extreme profile and two Free per paid; target at least 50 for cushion; pre-fund deficits and outstanding commitments before admitting customers. At low counts no affordable price guarantees covering fixed costs. If Free usage exceeds planned budget, restrict new Free work (not paid commitments). Provider price changes require re-quote new orders, dynamic cost-based debits under disclosed tariffs, and reserve headroom; no silent reduction of already-paid entitlements. Keep limits on concurrency, model tokens, retries and tools. Actual rates, contract benefits, fees, tax and demand require review. A twofold multiplier is a stress assumption, not a reason to charge twice.

## Actual evidence blockers
Cloudflare account reachable, billing usage GET refused (403, missing billing:read); unpaid invoice endpoint 404; AI Gateway invoice preview returns customer not onboarded. No invoice amounts established. Targeted Gmail search for provider invoice/receipt/billing/payment within 120 days returned support correspondence but no invoice in the retrieved results. No OpenAI invoice read connector available. Public tariff is not an account bill. Cloudflare Workers Paid minimum $5: https://developers.cloudflare.com/workers/platform/pricing/ ; Tavily $0.008/API credit: https://www.tavily.com/pricing ; OpenAI official rate table: https://developers.openai.com/api/docs/pricing (different context/processing modes and model IDs must be distinguished). BI announced QRIS MDR expansion effective Oct 1 2026; verify merchant category and actual fees, never assume zero for all payments: https://www.bi.go.id/id/publikasi/ruang-media/news-release/Pages/sp_2815926.aspx .

## Release status
Keep prices in proposal mode. Before paid launch, reconcile provider account invoices and measured seven-capability receipts, confirm settlement/fee terms and approved credit tariff, validate capacity and fund obligations, finish independent review and obtain explicit owner approval. Existing price catalog is unchanged.
