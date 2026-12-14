-- Offline prototype only. Install before journal events exist; not a D1 migration.
CREATE TABLE core_task_outbox (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  receipt_ref TEXT,
  PRIMARY KEY(user_id,workspace_id,task_id,revision),
  UNIQUE(user_id,workspace_id,task_id,receipt_ref),
  FOREIGN KEY(user_id,workspace_id,task_id,revision)
    REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
CREATE TRIGGER core_task_event_outbox AFTER INSERT ON core_task_events
BEGIN
  INSERT INTO core_task_outbox(user_id,workspace_id,task_id,revision)
    VALUES(NEW.user_id,NEW.workspace_id,NEW.task_id,NEW.revision);
END;
