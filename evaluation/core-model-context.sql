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

-- Offline one-shot readiness record. Never grants permission to send.
CREATE TABLE core_model_context_dispatch_checks (
  operation_key TEXT PRIMARY KEY REFERENCES core_model_context_grants(operation_key) ON DELETE CASCADE,
  grant_id TEXT NOT NULL UNIQUE REFERENCES core_model_context_grants(grant_id) ON DELETE CASCADE,
  context_digest TEXT NOT NULL CHECK(length(context_digest)=64),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64),
  input_tokens INTEGER NOT NULL CHECK(input_tokens BETWEEN 1 AND 9007199254740991),
  output_bound INTEGER NOT NULL CHECK(output_bound BETWEEN 0 AND 9007199254740991),
  upper_micro_usd INTEGER NOT NULL CHECK(upper_micro_usd BETWEEN 1 AND 9007199254740991),
  checked_at INTEGER NOT NULL
);
