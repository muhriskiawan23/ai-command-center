-- No automatic expiry: an ambiguous writer must be fenced before manual recovery.
CREATE TABLE library_operation_lock (
 lock_key TEXT PRIMARY KEY,
 holder TEXT NOT NULL UNIQUE,
 acquired_at_ms INTEGER NOT NULL CHECK(acquired_at_ms>=0)
) STRICT;
CREATE TRIGGER library_operation_lock_immutable BEFORE UPDATE ON library_operation_lock
BEGIN SELECT RAISE(ABORT,'lock immutable'); END;
