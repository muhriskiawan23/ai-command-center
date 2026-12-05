-- Offline UMI-007 only. No remote migration. Store consent and metadata, not text.
CREATE TABLE core_model_context_grants (
  grant_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation_key TEXT NOT NULL UNIQUE REFERENCES core_local_openai_dispatches(operation_key) ON DELETE CASCADE,
  binding_json TEXT NOT NULL CHECK(length(binding_json)<=8192),
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>issued_at AND expires_at-issued_at<=60000),
  revoked_at INTEGER CHECK(revoked_at IS NULL OR revoked_at>=issued_at),
  prepared_digest TEXT CHECK(prepared_digest IS NULL OR length(prepared_digest)=64),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
