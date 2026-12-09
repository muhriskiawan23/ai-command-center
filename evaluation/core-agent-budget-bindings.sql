-- Offline metadata linking an approved Agent proposal to the existing
-- OpenAI reservation and its independently configured token bounds.
-- This is NOT a second balance, payment ledger, or production migration.
CREATE TABLE core_agent_budget_bindings (
 operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 approval_id TEXT NOT NULL,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
 input_bound INTEGER NOT NULL CHECK(typeof(input_bound)='integer' AND input_bound BETWEEN 1 AND 9007199254740991),
 output_bound INTEGER NOT NULL CHECK(typeof(output_bound)='integer' AND output_bound BETWEEN 0 AND 9007199254740991),
 UNIQUE(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,workspace_id,task_id,approval_id) REFERENCES core_action_approvals(user_id,workspace_id,task_id,approval_id) ON DELETE CASCADE
);
CREATE TRIGGER core_agent_budget_binding_immutable BEFORE UPDATE ON core_agent_budget_bindings
BEGIN SELECT RAISE(ABORT,'agent_budget_binding_immutable'); END;
