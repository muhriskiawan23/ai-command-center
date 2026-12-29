CREATE TABLE ai_jobs_staging_identity(
  marker TEXT PRIMARY KEY CHECK(marker='isolated_ai_jobs_turso_v1')
);
INSERT INTO ai_jobs_staging_identity VALUES('isolated_ai_jobs_turso_v1');
