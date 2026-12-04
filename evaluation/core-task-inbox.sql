-- Offline single-consumer projection only; not a D1 migration.
CREATE TABLE core_task_inbox (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY(user_id,workspace_id,task_id,revision),
  FOREIGN KEY(user_id,workspace_id,task_id,revision)
    REFERENCES core_task_outbox(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
CREATE TABLE core_task_projection (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 512),
  event_type TEXT NOT NULL CHECK(event_type IN ('start','finish','wait_for_approval','approval_observed','cancel_requested')),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id,revision)
    REFERENCES core_task_inbox(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
