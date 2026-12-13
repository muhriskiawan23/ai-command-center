-- Immutable reviewed Forge patch bytes in the staging D1 database.
CREATE TABLE core_forge_reviewed_patches (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 1 AND 510),
  artifact_id TEXT NOT NULL,
  artifact_version INTEGER NOT NULL CHECK(artifact_version BETWEEN 1 AND 512),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  base_sha TEXT NOT NULL CHECK(length(base_sha)=40 AND base_sha NOT GLOB '*[^0-9a-f]*'),
  bytes BLOB NOT NULL CHECK(typeof(bytes)='blob' AND length(bytes) BETWEEN 1 AND 180000),
  PRIMARY KEY(user_id,workspace_id,task_id,step_id,expected_revision),
  UNIQUE(user_id,workspace_id,artifact_id,artifact_version),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(user_id,workspace_id,artifact_id,artifact_version) REFERENCES core_artifact_versions(user_id,workspace_id,artifact_id,version) ON DELETE CASCADE
);
