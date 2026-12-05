-- BOR-007 offline schema candidate only. Never apply to a remote database.
-- Assumes users(id) exists. Personal workspaces only; shared membership is deferred.
CREATE TABLE core_workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
  created_at INTEGER NOT NULL,
  UNIQUE(user_id,id)
);
CREATE TABLE core_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE,
  UNIQUE(user_id,workspace_id,id),
  UNIQUE(user_id,workspace_id,request_id)
);
CREATE TABLE core_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('document','research','code','image','audio','video','other')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX core_tasks_scope ON core_tasks(user_id,workspace_id,created_at);
CREATE INDEX core_artifacts_scope ON core_artifacts(user_id,workspace_id,created_at);
