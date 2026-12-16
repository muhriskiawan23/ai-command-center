-- Offline disposable fixture only. Not a production migration or a money ledger.
-- Immutable metadata binds one managed dispatch to an existing hold and external claim.
CREATE TABLE core_managed_agent_dispatch_intents (
 user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
 operation_key TEXT NOT NULL UNIQUE CHECK(length(operation_key)=64 AND operation_key NOT GLOB '*[^0-9a-f]*'),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 model_id TEXT NOT NULL, limit_cents INTEGER NOT NULL CHECK(limit_cents BETWEEN 1 AND 100),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_agent_external_claims(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_managed_dispatch_requires_hold BEFORE INSERT ON core_managed_agent_dispatch_intents
WHEN NOT EXISTS(
 SELECT 1 FROM company_credit_holds h JOIN core_agent_external_claims c
 ON c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id AND c.run_id=NEW.run_id
 WHERE h.job_id=NEW.operation_key AND h.user_id=NEW.user_id AND h.provider='openai-managed-session'
 AND h.max_units=NEW.limit_cents*10000 AND c.adapter_id='openai-managed-session-v1'
 AND c.acceptance_digest IS NULL AND c.accepted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.job_id=h.job_id)
 AND EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0)
)
BEGIN SELECT RAISE(ABORT,'managed_dispatch_hold_required'); END;
CREATE TRIGGER core_managed_dispatch_immutable BEFORE UPDATE ON core_managed_agent_dispatch_intents
BEGIN SELECT RAISE(ABORT,'managed_dispatch_immutable'); END;
