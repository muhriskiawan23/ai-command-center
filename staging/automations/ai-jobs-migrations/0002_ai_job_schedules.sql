-- Jadwal berulang. kind='daily' berarti "berulang"; detailnya ada di schedule_json.
ALTER TABLE ai_jobs ADD COLUMN schedule_json TEXT;
CREATE INDEX ai_jobs_owner ON ai_jobs(user_id, status);
CREATE INDEX ai_job_runs_owner ON ai_job_runs(user_id, job_id, due_at);
