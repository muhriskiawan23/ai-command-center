-- REVIEW CANDIDATE ONLY. Dedicated reminder ledger; not part of root migrations or an approved production operation.
CREATE TABLE user_reminders (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  creation_key TEXT NOT NULL CHECK(length(creation_key)=64),
  note TEXT NOT NULL CHECK(length(note) BETWEEN 1 AND 500),
  schedule_json TEXT NOT NULL CHECK(json_valid(schedule_json) AND length(schedule_json)<=512),
  state TEXT NOT NULL CHECK(state IN ('active','paused','cancelled','completed')),
  next_due INTEGER,
  last_due INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,id),
  CHECK((state='active' AND next_due IS NOT NULL) OR (state<>'active' AND next_due IS NULL)),
  CHECK(next_due IS NULL OR last_due IS NULL OR next_due>last_due)
);
CREATE INDEX user_reminders_due ON user_reminders(next_due,user_id,id) WHERE state='active';
CREATE INDEX user_reminders_owner ON user_reminders(user_id,updated_at DESC,id);

CREATE TABLE user_reminder_inbox (
  user_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  note TEXT NOT NULL CHECK(length(note) BETWEEN 1 AND 500),
  delivered_at INTEGER NOT NULL CHECK(delivered_at>=due_at),
  read_at INTEGER,
  PRIMARY KEY(user_id,reminder_id,due_at),
  FOREIGN KEY(user_id,reminder_id) REFERENCES user_reminders(user_id,id) ON DELETE CASCADE
);
CREATE INDEX user_reminder_inbox_owner ON user_reminder_inbox(user_id,delivered_at DESC,reminder_id,due_at);

-- Publishing an in-app inbox event and advancing the schedule are atomic.
-- A duplicate event aborts the update; neither half can be committed alone.
CREATE TRIGGER user_reminders_publish_due AFTER UPDATE OF last_due ON user_reminders
WHEN NEW.last_due IS NOT OLD.last_due
BEGIN
  SELECT CASE WHEN OLD.state<>'active' OR NEW.last_due IS NOT OLD.next_due
    OR NEW.updated_at<NEW.last_due OR NEW.revision<>OLD.revision+1
    OR NEW.user_id<>OLD.user_id OR NEW.id<>OLD.id OR NEW.note<>OLD.note
    OR NEW.schedule_json<>OLD.schedule_json
    OR NEW.state NOT IN ('active','completed')
    OR (NEW.state='active' AND NEW.next_due<=NEW.updated_at)
    THEN RAISE(ABORT,'invalid reminder delivery') END;
  INSERT INTO user_reminder_inbox(user_id,reminder_id,due_at,note,delivered_at)
  VALUES(OLD.user_id,OLD.id,NEW.last_due,OLD.note,NEW.updated_at);
END;
