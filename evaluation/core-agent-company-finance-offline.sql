-- Optional co-located disposable fixture only. Install transactionally after
-- Agent, company funding, and source journal schemas, BEFORE any Agent reserve.
CREATE TABLE company_agent_bridge_fixture(id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
CREATE TRIGGER company_agent_bridge_fresh BEFORE INSERT ON company_agent_bridge_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_agent_bridge_fixture)
 OR NOT EXISTS(SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1)
 OR NOT EXISTS(SELECT 1 FROM company_source_journal_version WHERE id=1)
 OR EXISTS(SELECT 1 FROM core_agent_budget_bindings)
 THEN RAISE(ABORT,'fresh agent company bridge required') END;
END;
INSERT INTO company_agent_bridge_fixture VALUES(1);
CREATE TRIGGER company_agent_bridge_update BEFORE UPDATE ON company_agent_bridge_fixture BEGIN SELECT RAISE(ABORT,'immutable bridge'); END;
CREATE TRIGGER company_agent_bridge_delete BEFORE DELETE ON company_agent_bridge_fixture BEGIN SELECT RAISE(ABORT,'immutable bridge'); END;
CREATE VIEW company_agent_hold_expected AS
SELECT c.operation_key,c.user_id,c.workspace_id,c.task_id,h.term_id,h.held_ms,h.max_units,h.rate_version
FROM core_task_budget_reservations c JOIN company_credit_holds h ON h.job_id=c.operation_key
JOIN company_credit_terms t ON t.term_id=h.term_id
WHERE h.user_id=c.user_id AND t.user_id=c.user_id AND h.provider='openai-responses' AND h.max_units=c.reserved_micro_usd AND h.rate_version=c.rate_version AND date(h.held_ms/1000,'unixepoch')=c.day;
CREATE TRIGGER company_agent_binding_guard BEFORE INSERT ON core_agent_budget_bindings BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_agent_hold_expected h WHERE h.operation_key=NEW.operation_key AND h.user_id=NEW.user_id AND h.workspace_id=NEW.workspace_id AND h.task_id=NEW.task_id)
 OR EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=NEW.operation_key)
 OR NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0)
 THEN RAISE(ABORT,'agent company hold required') END;
END;
CREATE TRIGGER company_agent_claim_guard BEFORE INSERT ON core_agent_external_claims
WHEN EXISTS(SELECT 1 FROM core_agent_budget_bindings b WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_agent_hold_expected h JOIN core_agent_budget_bindings b ON b.operation_key=h.operation_key WHERE h.user_id=NEW.user_id AND h.workspace_id=NEW.workspace_id AND h.task_id=NEW.task_id AND b.proposal_digest=NEW.proposal_digest AND NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=h.operation_key))
 OR NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0)
 THEN RAISE(ABORT,'agent company hold required') END;
END;
CREATE TRIGGER company_agent_settlement_guard BEFORE INSERT ON core_task_budget_settlements
WHEN EXISTS(SELECT 1 FROM core_agent_budget_bindings WHERE operation_key=NEW.operation_key) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_agent_hold_expected h JOIN company_credit_terms t ON t.term_id=h.term_id
 JOIN company_expense_receipts r ON r.job_id=h.operation_key JOIN company_source_journal j ON j.source_key=json_array('expense',r.provider,r.receipt_id)
 WHERE h.operation_key=NEW.operation_key AND r.provider='openai-responses' AND r.receipt_id=NEW.provider_request_digest AND r.bucket=t.sku AND r.rate_version=h.rate_version AND r.incurred_ms>=h.held_ms AND r.cost_micro_usd=NEW.actual_micro_usd AND r.debit_microcredits=NEW.actual_micro_usd AND j.occurred_ms=r.incurred_ms AND j.micro_usd=r.cost_micro_usd AND j.debit_account='5100' AND j.credit_account='2200')
 THEN RAISE(ABORT,'agent company journal required') END;
END;
