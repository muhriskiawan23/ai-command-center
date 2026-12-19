-- Offline fixture only. Terminal turn evidence is neither artifact nor settlement.
CREATE TABLE core_managed_agent_terminal_observations (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 session_id TEXT NOT NULL,turn_id TEXT NOT NULL,
 acceptance_digest TEXT NOT NULL CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 terminal_status TEXT NOT NULL CHECK(terminal_status IN ('completed','failed','cancelled')),
 observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at>=0),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_managed_agent_root_turns(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_managed_terminal_binding_guard BEFORE INSERT ON core_managed_agent_terminal_observations
WHEN NOT EXISTS(
 SELECT 1 FROM core_managed_agent_root_turns r
 JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
 JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 WHERE r.user_id=NEW.user_id AND r.workspace_id=NEW.workspace_id AND r.task_id=NEW.task_id AND r.run_id=NEW.run_id
 AND r.session_id=NEW.session_id AND b.session_id=NEW.session_id AND r.turn_id=NEW.turn_id
 AND r.acceptance_digest=NEW.acceptance_digest AND b.acceptance_digest=NEW.acceptance_digest
 AND c.acceptance_digest=NEW.acceptance_digest AND c.adapter_id='openai-managed-session-v1'
 AND c.accepted_at IS NOT NULL AND c.accepted_at<=r.observed_at AND r.observed_at<=NEW.observed_at
)
BEGIN SELECT RAISE(ABORT,'managed_terminal_binding_mismatch'); END;
CREATE TRIGGER core_managed_terminal_immutable BEFORE UPDATE ON core_managed_agent_terminal_observations
BEGIN SELECT RAISE(ABORT,'managed_terminal_immutable'); END;
