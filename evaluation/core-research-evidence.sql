-- BOR-009 candidate schema for local and separately reviewed isolated staging.
-- Apply after core-workspace-schema.sql, core-task-journal.sql and core-artifact-handoff.sql.
-- Contains normalized coverage metadata only.
CREATE TABLE core_research_evidence (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version = 1),
  evidence_json TEXT NOT NULL CHECK(length(evidence_json) BETWEEN 1 AND 16384),
  PRIMARY KEY(user_id,workspace_id,artifact_id,version),
  FOREIGN KEY(user_id,workspace_id,artifact_id,version)
    REFERENCES core_artifact_versions(user_id,workspace_id,artifact_id,version) ON DELETE CASCADE
);
