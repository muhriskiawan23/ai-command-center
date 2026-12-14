-- Isolated QA candidate ONLY. Never register as a production migration.
-- Pair with BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED=true in isolated QA.
-- Do not apply independently of the matching application or expose the QA route.
CREATE TABLE core_studio_cleanup_pending(
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,
 PRIMARY KEY(user_id,workspace_id,task_id)
);
DROP TRIGGER core_studio_report_cleanup;
CREATE TRIGGER core_studio_report_cleanup AFTER DELETE ON core_studio_reports
BEGIN
 INSERT OR IGNORE INTO core_studio_cleanup_pending VALUES(OLD.user_id,OLD.workspace_id,OLD.report_task_id);
END;

-- Require the full isolated Memory and Automation schema before applying.
-- Do not discard consent or independent artifacts on Research replacement.
DROP TRIGGER core_chat_research_cleanup;
CREATE TRIGGER core_chat_research_cleanup AFTER DELETE ON core_chat_research
BEGIN
 DELETE FROM core_tasks WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id
  AND id IN (OLD.producer_task_id,OLD.studio_task_id);
 DELETE FROM core_workspaces WHERE user_id=OLD.user_id AND id=OLD.workspace_id
  AND NOT EXISTS (SELECT 1 FROM core_studio_cleanup_pending WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_tasks WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_artifacts WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_chat_workspace_memory_settings WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_automation_schedules WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_automation_consent_receipts WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM core_automation_consent_proposals WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id);
END;
