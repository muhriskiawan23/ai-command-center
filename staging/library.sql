-- Library schema. Staging only until the production release PR moves it into migrations/.
CREATE TABLE IF NOT EXISTS library_file (
 file_id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL,
 digest TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,
 display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 255),
 size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 20000000),
 created_at_ms INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('reserved','ready','deleting')),
 UNIQUE(account_id,digest)
);
CREATE INDEX IF NOT EXISTS library_file_owner ON library_file(account_id,state,created_at_ms);
CREATE TABLE IF NOT EXISTS library_tombstone (
 object_key TEXT PRIMARY KEY,
 delete_after_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS library_quota BEFORE INSERT ON library_file
WHEN NEW.size_bytes + COALESCE((SELECT SUM(size_bytes) FROM library_file WHERE account_id=NEW.account_id),0) > 100000000
BEGIN SELECT RAISE(ABORT,'library_quota'); END;
