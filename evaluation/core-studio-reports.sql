-- Local F8 candidate; apply after Core Research dependencies in a rehearsal only.
-- Stores the deterministic coverage report, never source document text.
CREATE TABLE core_studio_reports (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 artifact_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version=1),
 report_task_id TEXT NOT NULL,
 response_id INTEGER NOT NULL UNIQUE REFERENCES core_chat_research(response_id) ON DELETE CASCADE,
 source_artifact_id TEXT NOT NULL,
 source_version INTEGER NOT NULL CHECK(source_version=1),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
 report_text TEXT NOT NULL CHECK(length(CAST(report_text AS BLOB)) BETWEEN 1 AND 16384),
 PRIMARY KEY(user_id,workspace_id,artifact_id,version),
 FOREIGN KEY(user_id,workspace_id,artifact_id,version) REFERENCES core_artifact_versions(user_id,workspace_id,artifact_id,version) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,report_task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,source_artifact_id,source_version) REFERENCES core_research_evidence(user_id,workspace_id,artifact_id,version) ON DELETE CASCADE
);
CREATE INDEX core_studio_reports_source ON core_studio_reports(user_id,workspace_id,source_artifact_id,source_version);
CREATE TRIGGER core_studio_report_cleanup AFTER DELETE ON core_studio_reports BEGIN
 DELETE FROM core_tasks WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id AND id=OLD.report_task_id;
 DELETE FROM core_workspaces WHERE user_id=OLD.user_id AND id=OLD.workspace_id
 AND NOT EXISTS (SELECT 1 FROM core_tasks WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id);
END;
