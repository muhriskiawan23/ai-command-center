-- ISOLATED STAGING CANDIDATE. Do not apply to production.
-- Never attach a trigger to the reminder inbox or modify the existing Cron.
-- The outbox observes already committed events; push failure cannot roll back reminders.
CREATE INDEX user_push_inbox_delivered ON user_reminder_inbox(delivered_at,user_id,reminder_id,due_at);
CREATE TABLE user_push_outbox (
  id TEXT PRIMARY KEY CHECK(length(id)=32),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reminder_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  subscription_id TEXT NOT NULL REFERENCES user_push_subscriptions(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE CHECK(length(session_hash)=64),
  subscription_updated_at INTEGER NOT NULL,
  event_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at=event_at+900000),
  available_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','leased','accepted','dead','cancelled','uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  lease_token TEXT UNIQUE,
  lease_until INTEGER,
  last_attempt_at INTEGER,
  last_outcome TEXT CHECK(last_outcome IS NULL OR last_outcome IN ('accepted','rate_limited','rejected','unknown','inactive','expired','gone','invalid_subscription')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id,reminder_id,due_at,subscription_id),
  FOREIGN KEY(user_id,reminder_id,due_at) REFERENCES user_reminder_inbox(user_id,reminder_id,due_at) ON DELETE CASCADE,
  CHECK((state='leased' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
     OR (state<>'leased' AND lease_token IS NULL AND lease_until IS NULL))
);
CREATE INDEX user_push_outbox_pending ON user_push_outbox(available_at,created_at,id) WHERE state='pending';
CREATE INDEX user_push_outbox_lease ON user_push_outbox(lease_until,id) WHERE state='leased';
CREATE INDEX user_push_outbox_subscription ON user_push_outbox(subscription_id);
CREATE INDEX user_push_outbox_session ON user_push_outbox(session_hash);
CREATE INDEX user_push_outbox_retention ON user_push_outbox(updated_at,id);
-- Reservations are not cascade-deleted with devices or outbox rows, so revoking
-- a subscription cannot refund a provider attempt or bypass the global budget.
-- Deleting an account erases the owner reference but preserves aggregate usage.
CREATE TABLE user_push_attempts (
  token TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  minute_bucket INTEGER NOT NULL,
  day_bucket INTEGER NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX user_push_attempts_minute ON user_push_attempts(minute_bucket);
CREATE INDEX user_push_attempts_day ON user_push_attempts(day_bucket,user_id);
CREATE INDEX user_push_attempts_retention ON user_push_attempts(attempted_at,token);
CREATE TRIGGER user_push_reserve_attempt AFTER UPDATE OF attempts ON user_push_outbox
WHEN NEW.attempts<>OLD.attempts
BEGIN
  SELECT CASE WHEN OLD.state<>'pending' OR NEW.state<>'leased'
    OR NEW.attempts<>OLD.attempts+1 OR NEW.last_attempt_at IS NULL
    OR NEW.lease_token IS NULL
    OR (SELECT COUNT(*) FROM user_push_attempts WHERE minute_bucket=CAST(NEW.last_attempt_at/60000 AS INTEGER))>=4
    OR (SELECT COUNT(*) FROM user_push_attempts WHERE day_bucket=CAST(NEW.last_attempt_at/86400000 AS INTEGER))>=100
    OR (SELECT COUNT(*) FROM user_push_attempts WHERE day_bucket=CAST(NEW.last_attempt_at/86400000 AS INTEGER) AND user_id=NEW.user_id)>=20
    THEN RAISE(ABORT,'invalid push attempt reservation') END;
  INSERT INTO user_push_attempts(token,user_id,minute_bucket,day_bucket,attempted_at)
    VALUES(NEW.lease_token,NEW.user_id,CAST(NEW.last_attempt_at/60000 AS INTEGER),
      CAST(NEW.last_attempt_at/86400000 AS INTEGER),NEW.last_attempt_at);
END;
