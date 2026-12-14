-- Fresh isolated QA schema only. Never a commercial invoice or entitlement.
CREATE TABLE dana_pilot_reservation (
 merchant_id TEXT PRIMARY KEY NOT NULL CHECK(length(merchant_id) BETWEEN 1 AND 64),
 owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 64),
 attempt_id TEXT NOT NULL UNIQUE CHECK(length(attempt_id) BETWEEN 1 AND 64),
 approval_id TEXT NOT NULL UNIQUE CHECK(length(approval_id) BETWEEN 1 AND 64),
 amount_idr INTEGER NOT NULL CHECK(amount_idr BETWEEN 1 AND 50000),
 reserved_ms INTEGER NOT NULL CHECK(reserved_ms>=0),
 mode TEXT NOT NULL CHECK(mode='hosted'),
 purpose TEXT NOT NULL CHECK(purpose='pilot_only')
) STRICT;
CREATE TRIGGER dana_pilot_no_replace BEFORE INSERT ON dana_pilot_reservation
WHEN EXISTS(SELECT 1 FROM dana_pilot_reservation p WHERE p.merchant_id=NEW.merchant_id OR p.attempt_id=NEW.attempt_id OR p.approval_id=NEW.approval_id)
BEGIN SELECT RAISE(ABORT,'pilot already reserved'); END;
CREATE TRIGGER dana_pilot_no_update BEFORE UPDATE ON dana_pilot_reservation BEGIN SELECT RAISE(ABORT,'immutable pilot'); END;
CREATE TRIGGER dana_pilot_no_delete BEFORE DELETE ON dana_pilot_reservation BEGIN SELECT RAISE(ABORT,'immutable pilot'); END;
