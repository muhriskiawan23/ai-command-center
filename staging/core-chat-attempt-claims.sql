-- Isolated candidate only. Never apply to production without approved retention,
-- migration, rollback and operational reconciliation procedure.
-- A claim proves admission, NOT provider dispatch, receipt or settlement.
CREATE TABLE core_chat_attempt_claims (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK(length(request_id)=36),
  claimed_at INTEGER NOT NULL CHECK(claimed_at>=0),
  PRIMARY KEY(user_id,request_id)
) WITHOUT ROWID;

-- Legacy UUID lookup is owner-scoped and case-insensitive. Non-unique by
-- design: historical collisions must be held, never silently deduplicated.
CREATE INDEX core_chat_attempt_legacy_uuid_idx ON messages(user_id, idempotency_key COLLATE NOCASE) WHERE idempotency_key IS NOT NULL;
