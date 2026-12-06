# Provider cost reconciliation contract — review only

Candidate baseline: 5a37697c564eab377a47918f6d6c6e4362b4b0bc (#604).
Status: G10 / UMI-012 HOLD. This document does not authorize billing, financial writes,
release of holds, provider dispatch, remote migration, production deployment or merge.

## Existing constraints

- `src/billing-quote-core.js`: USD subscription and top-up quote preview only; local
  payment conversion, fees and contribution margin are separate from provider charges.
- `src/billing-provider-metering-offline.js` and
  `src/billing-synthetic-usage-reservations.js`: synthetic credit holds and measured token
  receipts only; no live customer grants. Zero or missing usage is not proof of zero cost.
- `evaluation/core-terminal-billing-proof.js`: reconstructs integrity and arithmetic,
  explicitly not independent provider attestation.
- Keep the existing exact-response settlement requirements, rate version and identity
  fences. Never replace them with a total from the Costs API.

## Proposed independent ledgers (requires owner review)

A. Customer credits: immutable grants, reservations, debits and reversals under an
approved published tariff. Customer charges are a BOR AI contractual amount, not an
assertion that the provider charged the same amount. This may require revised customer
terms, refund policy, schema, tariff versioning and independent legal/accounting review.
Do not activate any real credit settlement on this basis now.

B. Provider liability: maintain per-operation upper-bound holds, verified usage
observations and independently obtained provider monetary totals in separate records.
Never label locally computed token cost as actual final provider charge. Do not use
an unconfirmed final amount to increase spendable provider budget or customer credits.

C. Cash/accounting reconciliation: immutable aggregate provider statement evidence
scoped to provider organization, project, currency, exact UTC interval and charge
categories. Preserve original invoice/statement identifier, collection time, digest,
revision/supersession and finality source. Corrections and credits are new records,
never overwrites. Compare full in-scope estimated/measured costs and independently
observed totals; unexplained differences stay in a reconciliation exception queue.
Use integer micro-USD and exact decimal parsing, never binary floating point.

## What aggregate proof can and cannot establish

- An independently retrieved aggregate total establishes only its documented scope
  and observation time. It does not independently prove finality, complete request
  attribution, or the exact charge for an individual response.
- Missing pagination, ambiguous interval/project/line item, adjustments, discounts,
  cached tokens, tool costs, time-zone differences, or unpriced modality => incomplete.
- Even an exact sum match does not authorize individual settlement or release.
- Never distribute an aggregate residual across responses and describe the result
  as provider-attested. Never set missing or null usage to zero.
- An aggregate window settlement policy would be a distinct accounting and budget
  model, with its own independently verified finality and completeness, immutable
  reconciliation journal, duplicate protection, bounded exposure, explicit approval,
  and migration/rollback tests. Until approved, the current operation-level holds remain.

## Provider question for the official support channel

Does the OpenAI API offer an independently retrievable final all-in monetary charge
for a specific Responses API response ID, including cache discounts, reasoning/tool
charges, corrections and terminal interrupted/cancelled outcomes? If yes, please
identify the supported endpoint/export fields, authorization scope, response-to-project
identity binding, currency precision, finality and adjustment semantics. If no, please
confirm the supported authoritative aggregate reconciliation mechanism, documented
finality/late adjustments and attribution limitations. No API keys, user messages or
customer data are required to answer this capability question. Do not send another
paid request solely to generate evidence.

Official references:
- https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs
- https://developers.openai.com/api/reference/resources/responses/methods/retrieve

## Acceptance before any alternate financial architecture

1. Provider-backed evidence contract verified against actual documentation or written
   confirmation; no invented per-response currency field.
2. Independent reviewer approves ledger separation, revenue/tariff, customer terms,
   reconciliation window finality and treatment of corrections.
3. Additive synthetic schema and transactions test duplicate, missing, negative
   adjustment, cross-scope, concurrent, replay and rollback cases.
4. Actual hosted D1 bounds measured; no real settlement enabled by synthetic proof.
5. Owner explicitly approves revised business and financial release gates.
Until these are satisfied, retain all existing holds and production release HOLD.
