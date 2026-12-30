-- Candidate production D1 migration, not auto-applied. Review recovery and current schema first.
CREATE TABLE ai_jobs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, prompt TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('once','daily')),
  local_minute INTEGER CHECK(local_minute BETWEEN 0 AND 1439),
  utc_offset_min INTEGER NOT NULL DEFAULT 420,
  next_run_at INTEGER, schedule_json TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','cancelled','done'))
);
CREATE INDEX ai_jobs_due ON ai_jobs(status, next_run_at);
CREATE TABLE ai_job_runs (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES ai_jobs(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0, model_started INTEGER NOT NULL DEFAULT 0 CHECK(model_started IN (0,1)),
  search_started INTEGER NOT NULL DEFAULT 0 CHECK(search_started IN (0,1)), lease TEXT, lease_until INTEGER,
  started_at INTEGER, result TEXT, error TEXT,
  UNIQUE(job_id, due_at)
);
CREATE INDEX ai_job_runs_state ON ai_job_runs(status, lease_until);

CREATE INDEX ai_jobs_owner ON ai_jobs(user_id, status);
CREATE INDEX ai_job_runs_owner ON ai_job_runs(user_id, job_id, due_at);
