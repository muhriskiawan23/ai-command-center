# BOR Core Responses — commercial integration gate (2026-12-16)
 
Scope: read-only live topology review and offline release design. No production migration, entitlement change, paid provider call or deployment.
 
## Observed live boundary
 
- Active production worker ai-command-center: version 32cc771f-3e48-48bf-8eb5-228ee4952631 (v757), 100% traffic.
- Its only D1 binding is DB (bor-ai-chat). DANA_COMMERCIAL_DB is absent.
- Separate bor-ai-commercial-billing-staging already contains bor_commercial_credit_lots, dana_review_meter_balance, dana_review_meter_hold and dana_review_meter_outcome. Do not create a new database or promote this staging database by assumption.
- Application DB has core_task_journals, core_task_events, core_task_outbox, core_action_approvals and daily_usage. It does not yet contain core_agent_external_claims, core_agent_response_pins, or core_task_budget_reservations.
- Existing src/dana-commercial-metering.js supports workers-ai text, not OpenAI Responses. The company-finance bridge in evaluation is explicitly synthetic. Neither is a production Responses settlement adapter.
- Live staging hold guard additionally fences subscription term replacement and unresolved upgrade orders. Preserve those predicates; do not replace with older review SQL.
- The observed dana_usage_guard requires used_ms within the paid term. A measured outcome after term expiry can abort its automatic usage insertion; unresolved holds must be retained for reconciliation. Never backdate usage or move a charge to another term merely to bypass the trigger.
 
## Candidate evidence
 
PR #770 c652209b98f7f1b60e52b662c388d07c829c8f6d: 38 offline tests passed, zero failures/skips, independent GET usage fixture and existing synthetic company expense posting passed. This is not live financial evidence.
 
## Implementation boundary
 
D1 batch is local to a single database. Do not assert atomicity between DB and a separate commercial binding. Keep the existing commercial hold/outcome/debit ledger as the single customer entitlement authority. Application-side provider counters constrain company exposure; they must not also debit customer credits.
 
Before any provider POST:
1. Establish exact owner/task/run, immutable request digest, rate version and upper bounds, active grant, project and approved standard text tariff.
2. Persist a durable, uniquely keyed cross-database coordination intent with exact owner and quote digest. Reserve commercial hold using an operation-derived stable request ID; confirm readback. Do not create a second credit lot or duplicate customer ledger.
3. Reserve existing application provider budget and consume exact approval. Recheck both holds and journal, then claim the one permitted provider request. A partial or uncertain preparation cannot dispatch. Never retry a claimed provider POST.
4. Persist acceptance and response pin together in application DB. Record unknown outcome if provider response is lost; no fabricated response ID, no refund by elapsed time.
 
After provider evidence:
5. Independent project-scoped GET must match accepted response ID, model, correlation, text-only constraints and measured usage. Require trusted tariff attestation. Failed/incomplete/cancelled responses need their own reconciliation contract; do not classify as no charge.
6. Persist verified settlement intent before writing commercial outcome; use stable request/receipt IDs and original quote/term. Commercial outcome and usage debit remain one transaction inside its own D1. Verify exact outcome readback, then finalize application counters/journal once. If the second write fails, reconcile from the existing outcome without reposting provider request or debiting again.
7. A zero-charge release requires proof that dispatch never occurred or authoritative no-charge evidence, and a durable cancellation/claim fence. Expired terms and conflicting receipts remain review-required until policy and schema support them.
 
## Required tests and gates
 
- Two isolated databases, real SQL triggers (including upgrade/reversal fences), fault injection before/after each committed phase, exact replay readback and cross-owner denial.
- Term expiry before response settlement, cancelled/failed provider responses, duplicate response receipt, reversed/upgrade-fenced grant, missing or changed pin, lost acceptance, partial reservation, rollback and recovery.
- Approved tariff/model/project and company exposure policy, no fixture secret or synthetic company-finance database in production.
- Reviewed additive application migration and separately reviewed commercial identity and binding promotion; verify actual data and rollback plan without deleting databases.
- Native D1/Workerd proof, exact-head full regression/E2E, P0 review and release approval before enabling any production route.
 
Decision: release blocked at real commercial integration. Do not enable managed sessions or Responses Agent dispatch in production on offline evidence.
