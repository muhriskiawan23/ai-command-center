-- Offline schema evaluation only; NOT a deployable production migration.
-- This table is a local ownership pin, not evidence of billing settlement.
-- The trusted adapter must first obtain a matching provider session response
-- after an immutable commercial hold and journal start. Never accept a client ID.
CREATE TABLE core_managed_agent_session_pins (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 step_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 start_revision INTEGER NOT NULL CHECK(start_revision BETWEEN 1 AND 512),
 operation_key TEXT NOT NULL CHECK(length(operation_key)=64 AND operation_key NOT GLOB '*[^0-9a-f]*'),
 provider_session_id TEXT NOT NULL CHECK(length(provider_session_id) BETWEEN 6 AND 205 AND substr(provider_session_id,1,5)='sess_' AND substr(provider_session_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
 kind TEXT NOT NULL CHECK(kind IN ('agent','forge')),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(operation_key),
 UNIQUE(provider_session_id),
 FOREIGN KEY(user_id,workspace_id,task_id,start_revision)
 REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER core_managed_agent_pin_guard BEFORE INSERT ON core_managed_agent_session_pins
BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM core_task_events e JOIN core_task_journals j
 ON j.user_id=e.user_id AND j.workspace_id=e.workspace_id AND j.task_id=e.task_id
 WHERE e.user_id=NEW.user_id AND e.workspace_id=NEW.workspace_id AND e.task_id=NEW.task_id
 AND e.revision=NEW.start_revision AND j.revision=NEW.start_revision
 AND json_extract(e.event_json,'$.type')='start'
 AND json_extract(e.event_json,'$.taskId')=NEW.task_id
 AND json_extract(e.event_json,'$.stepId')=NEW.step_id
 AND json_extract(e.event_json,'$.runId')=NEW.run_id
 AND json_extract(e.event_json,'$.admissionRef')=NEW.operation_key
 AND json_extract(e.event_json,'$.expectedRevision')=NEW.start_revision-1
 AND EXISTS(SELECT 1 FROM json_each(j.plan_json) p
 WHERE json_extract(p.value,'$.id')=NEW.step_id
 AND json_extract(p.value,'$.capability')=NEW.kind
 AND json_extract(p.value,'$.action')=NEW.kind||'.managed_session')
 ) THEN RAISE(ABORT,'managed agent journal start mismatch') END;
END;
CREATE TRIGGER core_managed_agent_pin_no_update BEFORE UPDATE ON core_managed_agent_session_pins
BEGIN SELECT RAISE(ABORT,'immutable managed agent pin'); END;
