-- Candidate only. Never apply to production without review.
CREATE TABLE library_account_quota (
 account_id TEXT PRIMARY KEY,
 quota_bytes INTEGER NOT NULL CHECK(quota_bytes IN (100000000,2000000000,5000000000))
) STRICT;
CREATE TABLE library_object (
 file_id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES library_account_quota(account_id),
 object_key TEXT NOT NULL UNIQUE,
 display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 255),
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
 created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
 state TEXT NOT NULL CHECK(state IN ('reserved','ready','deleting')),
 UNIQUE(account_id,file_id)
) STRICT;
CREATE INDEX library_owner_state ON library_object(account_id,state,created_at_ms);
CREATE TRIGGER library_reserve_quota BEFORE INSERT ON library_object BEGIN
 SELECT CASE WHEN NEW.state!='reserved' OR NOT EXISTS(
 SELECT 1 FROM library_account_quota q WHERE q.account_id=NEW.account_id
 AND NEW.size_bytes<=q.quota_bytes-COALESCE((SELECT SUM(size_bytes) FROM library_object WHERE account_id=NEW.account_id),0)
 ) THEN RAISE(ABORT,'library quota exceeded or unavailable') END;
END;
CREATE TRIGGER library_object_identity BEFORE UPDATE ON library_object BEGIN
 SELECT CASE WHEN NEW.file_id!=OLD.file_id OR NEW.account_id!=OLD.account_id OR NEW.object_key!=OLD.object_key OR NEW.size_bytes!=OLD.size_bytes OR NEW.created_at_ms!=OLD.created_at_ms OR NEW.display_name!=OLD.display_name
 OR NOT ((OLD.state='reserved' AND NEW.state IN ('ready','deleting')) OR (OLD.state='ready' AND NEW.state='deleting'))
 THEN RAISE(ABORT,'invalid library transition') END;
END;
CREATE TRIGGER library_delete_guard BEFORE DELETE ON library_object WHEN OLD.state!='deleting' BEGIN
 SELECT RAISE(ABORT,'object deletion must be staged');
END;
