-- Offline SQLite prototype only; not a deployable D1 migration.
CREATE TABLE core_task_journals (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  plan_json TEXT NOT NULL CHECK(length(plan_json)<=65536),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 512),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE core_task_events (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 512),
  event_id TEXT NOT NULL,
  event_json TEXT NOT NULL CHECK(length(event_json)<=4096),
  PRIMARY KEY(user_id,workspace_id,task_id,revision),
  UNIQUE(user_id,workspace_id,task_id,event_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
