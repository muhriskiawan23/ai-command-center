-- Offline fixture. Provider response identity, not a financial receipt.
CREATE TABLE core_agent_response_pins (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 project_ref TEXT NOT NULL,model_id TEXT NOT NULL,
 response_id TEXT NOT NULL UNIQUE CHECK(length(response_id) BETWEEN 6 AND 255 AND substr(response_id,1,5)='resp_' AND substr(response_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
 correlation TEXT NOT NULL UNIQUE CHECK(length(correlation)=64 AND correlation NOT GLOB '*[^0-9a-f]*'),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 acceptance_digest TEXT NOT NULL CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_agent_external_claims(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_agent_response_pin_guard BEFORE INSERT ON core_agent_response_pins
WHEN NOT EXISTS(
 SELECT 1 FROM core_agent_external_claims c
 JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
 JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
 WHERE c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id AND c.run_id=NEW.run_id
 AND c.accepted_at IS NOT NULL AND c.acceptance_digest=NEW.acceptance_digest
 AND b.proposal_digest=c.proposal_digest AND b.operation_key=r.operation_key AND r.provider='openai' AND r.model_id=NEW.model_id
)
BEGIN SELECT RAISE(ABORT,'agent_response_pin_mismatch'); END;
CREATE TRIGGER core_agent_response_pin_immutable BEFORE UPDATE ON core_agent_response_pins
BEGIN SELECT RAISE(ABORT,'agent_response_pin_immutable'); END;
