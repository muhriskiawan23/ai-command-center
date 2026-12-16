-- Disposable fixture only. No release of credit or terminal status implied.
CREATE TABLE core_managed_agent_cancel_claims (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 session_id TEXT NOT NULL,turn_id TEXT NOT NULL,operation_key TEXT NOT NULL,
 cancellation_revision INTEGER NOT NULL CHECK(cancellation_revision BETWEEN 1 AND 512),
 claimed_at INTEGER NOT NULL CHECK(typeof(claimed_at)='integer' AND claimed_at>=0),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(operation_key),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_managed_agent_root_turns(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id,cancellation_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
CREATE TRIGGER core_managed_cancel_binding_guard BEFORE INSERT ON core_managed_agent_cancel_claims
WHEN NOT EXISTS(
 SELECT 1 FROM core_managed_agent_root_turns r
 JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
 JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 JOIN core_managed_agent_dispatch_intents i USING(user_id,workspace_id,task_id,run_id)
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 JOIN core_task_events e ON e.user_id=r.user_id AND e.workspace_id=r.workspace_id AND e.task_id=r.task_id AND e.revision=j.revision
 WHERE r.user_id=NEW.user_id AND r.workspace_id=NEW.workspace_id AND r.task_id=NEW.task_id AND r.run_id=NEW.run_id
 AND r.session_id=NEW.session_id AND b.session_id=NEW.session_id AND r.turn_id=NEW.turn_id
 AND b.operation_key=NEW.operation_key AND i.operation_key=NEW.operation_key
 AND c.adapter_id='openai-managed-session-v1' AND c.acceptance_digest=b.acceptance_digest AND r.acceptance_digest=b.acceptance_digest
 AND r.observed_at<=NEW.claimed_at AND j.revision=NEW.cancellation_revision
 AND json_extract(e.event_json,'$.type')='cancel_requested'
)
BEGIN SELECT RAISE(ABORT,'managed_cancel_binding_mismatch'); END;
CREATE TRIGGER core_managed_cancel_immutable BEFORE UPDATE ON core_managed_agent_cancel_claims
BEGIN SELECT RAISE(ABORT,'managed_cancel_immutable'); END;
