-- ISOLATED STAGING CANDIDATE ONLY. Do not apply to production.
-- Existing users/sessions, reminder schema, triggers and root migrations unchanged.
CREATE TABLE user_push_subscriptions (
  endpoint_digest TEXT PRIMARY KEY CHECK(length(endpoint_digest)=64),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE CHECK(length(session_hash)=64),
  id TEXT NOT NULL UNIQUE CHECK(length(id)=36),
  provider TEXT NOT NULL CHECK(provider IN ('fcm','mozilla','apple')),
  sealed TEXT NOT NULL CHECK(length(sealed) BETWEEN 40 AND 3500),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
  CHECK(expires_at IS NULL OR expires_at>updated_at)
);
CREATE INDEX user_push_owner ON user_push_subscriptions(user_id,updated_at DESC,id);
CREATE INDEX user_push_session ON user_push_subscriptions(session_hash);
