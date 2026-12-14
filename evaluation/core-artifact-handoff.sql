-- Offline prototype only. No artifact bytes or external storage integration.
CREATE UNIQUE INDEX core_artifact_producer_scope ON core_artifacts(user_id,workspace_id,id,task_id);
CREATE TABLE core_artifact_versions (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 512),
  producer_task_id TEXT NOT NULL,
  producer_revision INTEGER NOT NULL CHECK(producer_revision BETWEEN 1 AND 512),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  PRIMARY KEY(user_id,workspace_id,artifact_id,version),
  FOREIGN KEY(user_id,workspace_id,artifact_id,producer_task_id)
    REFERENCES core_artifacts(user_id,workspace_id,id,task_id) ON DELETE CASCADE,
  FOREIGN KEY(user_id,workspace_id,producer_task_id,producer_revision)
    REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
