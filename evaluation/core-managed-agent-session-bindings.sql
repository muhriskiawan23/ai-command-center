-- Offline rehearsal only, not a production migration or a second money ledger.
-- A trusted future atomic claim/ledger writer must bind the provider acceptance.
CREATE TABLE core_managed_agent_session_bindings (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 operation_key TEXT NOT NULL UNIQUE CHECK(length(operation_key)=64 AND operation_key NOT GLOB '*[^0-9a-f]*'),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 session_id TEXT NOT NULL UNIQUE CHECK(length(session_id) BETWEEN 6 AND 205 AND substr(session_id,1,5)='sess_' AND substr(session_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
 acceptance_digest TEXT NOT NULL CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_agent_external_claims(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_managed_agent_binding_insert BEFORE INSERT ON core_managed_agent_session_bindings
WHEN NOT EXISTS (
 SELECT 1 FROM core_agent_external_claims c
 WHERE c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id AND c.run_id=NEW.run_id
 AND c.adapter_id='openai-managed-session-v1' AND c.accepted_at IS NOT NULL AND c.acceptance_digest=NEW.acceptance_digest
)
BEGIN SELECT RAISE(ABORT,'managed_agent_claim_not_accepted'); END;
CREATE TRIGGER core_managed_agent_binding_update BEFORE UPDATE ON core_managed_agent_session_bindings
BEGIN SELECT RAISE(ABORT,'managed_agent_binding_immutable'); END;
