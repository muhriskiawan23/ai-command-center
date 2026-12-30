-- Apply only after doku-commercial-candidate.sql in isolated test storage.
-- All paid AI requests must use this reservation path before dispatch.
CREATE TABLE doku_credit_reservation (
 operation_id TEXT PRIMARY KEY NOT NULL,
 invoice_id TEXT NOT NULL,
 account_id TEXT NOT NULL,
 credits INTEGER NOT NULL CHECK(credits>0),
 reserved_at_ms INTEGER NOT NULL,
 FOREIGN KEY(invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id)
) STRICT;
CREATE TABLE doku_credit_resolution (
 operation_id TEXT PRIMARY KEY NOT NULL REFERENCES doku_credit_reservation(operation_id),
 outcome TEXT NOT NULL CHECK(outcome IN ('settled','released')),
 resolved_at_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER doku_reservation_guard BEFORE INSERT ON doku_credit_reservation
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_credit_usage WHERE operation_id=NEW.operation_id)
 OR NOT EXISTS(SELECT 1 FROM doku_subscription_term t JOIN doku_verified_purchase p USING(invoice_id,account_id)
 WHERE t.invoice_id=NEW.invoice_id AND t.account_id=NEW.account_id
 AND NEW.reserved_at_ms>=t.starts_at_ms AND NEW.reserved_at_ms<t.expires_at_ms
 AND NEW.credits<=p.credits
 -COALESCE((SELECT SUM(credits) FROM doku_credit_usage WHERE invoice_id=t.invoice_id),0)
 -COALESCE((SELECT SUM(r.credits) FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE r.invoice_id=t.invoice_id AND x.operation_id IS NULL),0))
 THEN RAISE(ABORT,'reservation unavailable') END;
END;
-- Replace direct debit guard with a reservation-only settlement fence.
DROP TRIGGER doku_usage_guard;
CREATE TRIGGER doku_usage_guard BEFORE INSERT ON doku_credit_usage
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM doku_credit_reservation r JOIN doku_credit_resolution x USING(operation_id)
 WHERE r.operation_id=NEW.operation_id AND r.invoice_id=NEW.invoice_id AND r.account_id=NEW.account_id
 AND r.credits=NEW.credits AND x.outcome='settled' AND x.resolved_at_ms=NEW.used_at_ms)
 THEN RAISE(ABORT,'verified reservation required') END;
END;
CREATE TRIGGER doku_resolution_guard BEFORE INSERT ON doku_credit_resolution
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM doku_credit_reservation r WHERE r.operation_id=NEW.operation_id AND NEW.resolved_at_ms>=r.reserved_at_ms)
 THEN RAISE(ABORT,'invalid resolution') END;
END;
CREATE TRIGGER doku_resolution_settle AFTER INSERT ON doku_credit_resolution WHEN NEW.outcome='settled'
BEGIN
 INSERT INTO doku_credit_usage(operation_id,invoice_id,account_id,credits,used_at_ms)
 SELECT operation_id,invoice_id,account_id,credits,NEW.resolved_at_ms FROM doku_credit_reservation WHERE operation_id=NEW.operation_id;
END;
CREATE TRIGGER doku_reservation_no_update BEFORE UPDATE ON doku_credit_reservation BEGIN SELECT RAISE(ABORT,'immutable reservation'); END;
CREATE TRIGGER doku_reservation_no_delete BEFORE DELETE ON doku_credit_reservation BEGIN SELECT RAISE(ABORT,'immutable reservation'); END;
CREATE TRIGGER doku_resolution_no_update BEFORE UPDATE ON doku_credit_resolution BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;
CREATE TRIGGER doku_resolution_no_delete BEFORE DELETE ON doku_credit_resolution BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;
