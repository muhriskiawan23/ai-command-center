-- Offline fixture only. A root turn pin is not a result artifact or billing receipt.
CREATE TABLE core_managed_agent_root_turns (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 session_id TEXT NOT NULL,turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 200 AND turn_id NOT GLOB '*[^A-Za-z0-9_-]*'),
 acceptance_digest TEXT NOT NULL CHECK(length(acceptance_digest)=64),
 observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at>=0),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(session_id,turn_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_managed_agent_session_bindings(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_managed_root_binding_guard BEFORE INSERT ON core_managed_agent_root_turns
WHEN NOT EXISTS(
 SELECT 1 FROM core_managed_agent_session_bindings b JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.run_id=NEW.run_id
 AND b.session_id=NEW.session_id AND b.acceptance_digest=NEW.acceptance_digest
 AND c.acceptance_digest=b.acceptance_digest AND c.accepted_at IS NOT NULL AND c.accepted_at<=NEW.observed_at
)
BEGIN SELECT RAISE(ABORT,'managed_root_binding_mismatch'); END;
CREATE TRIGGER core_managed_root_immutable BEFORE UPDATE ON core_managed_agent_root_turns
BEGIN SELECT RAISE(ABORT,'managed_root_immutable'); END;
