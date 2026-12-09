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
