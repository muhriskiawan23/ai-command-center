-- Isolated QA extension only. Apply on a fresh empty review schema after
-- dana-review-commercial-ledger.sql. Never migrate existing customer databases.
CREATE TABLE dana_ledger_receipt (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL, merchant_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro')), amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 grant_units INTEGER NOT NULL CHECK(grant_units>0), settled_ms INTEGER NOT NULL,
 UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TRIGGER dana_ledger_receipt_guard BEFORE INSERT ON dana_ledger_receipt BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_ledger_receipt WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND provider_reference=NEW.provider_reference)) OR NOT EXISTS(
 SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id JOIN dana_review_invoice i ON i.invoice_id=g.invoice_id
 WHERE g.invoice_id=NEW.invoice_id AND g.owner_id=NEW.owner_id AND s.owner_id=g.owner_id AND i.owner_id=g.owner_id AND s.merchant_id=NEW.merchant_id AND s.provider_reference=NEW.provider_reference AND s.sku=NEW.sku AND i.sku=s.sku AND i.amount_idr=NEW.amount_idr AND i.grant_units=NEW.grant_units AND g.grant_units=NEW.grant_units AND g.settled_ms=NEW.settled_ms
 ) THEN RAISE(ABORT,'receipt mismatch') END;
END;
CREATE TRIGGER dana_ledger_receipt_apply AFTER INSERT ON dana_review_grant BEGIN
 INSERT INTO dana_ledger_receipt SELECT NEW.invoice_id,NEW.owner_id,s.merchant_id,s.provider_reference,s.sku,i.amount_idr,NEW.grant_units,NEW.settled_ms FROM dana_review_settlement s JOIN dana_review_invoice i ON i.invoice_id=s.invoice_id WHERE s.invoice_id=NEW.invoice_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_ledger_receipt WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'missing receipt') END;
END;
CREATE TRIGGER dana_ledger_receipt_no_update BEFORE UPDATE ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TRIGGER dana_ledger_receipt_no_delete BEFORE DELETE ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TABLE dana_ledger_reversal (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_ledger_receipt(invoice_id),
 event_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('refund','chargeback')),
 amount_idr INTEGER NOT NULL CHECK(amount_idr>0), reversed_ms INTEGER NOT NULL,
 debt_units INTEGER NOT NULL CHECK(debt_units>=0)
) STRICT;
CREATE TRIGGER dana_ledger_reversal_guard BEFORE INSERT ON dana_ledger_reversal BEGIN
 SELECT CASE WHEN length(NEW.event_id)<1 OR length(NEW.event_id)>128 OR EXISTS(SELECT 1 FROM dana_ledger_reversal WHERE invoice_id=NEW.invoice_id OR event_id=NEW.event_id) OR NOT EXISTS(
 SELECT 1 FROM dana_ledger_receipt r WHERE r.invoice_id=NEW.invoice_id AND r.amount_idr=NEW.amount_idr AND NEW.reversed_ms>=r.settled_ms AND NEW.reversed_ms>=COALESCE((SELECT max(used_ms) FROM dana_review_usage WHERE invoice_id=r.invoice_id),0) AND NEW.debt_units=COALESCE((SELECT sum(units) FROM dana_review_usage WHERE invoice_id=r.invoice_id),0) AND NEW.debt_units<=r.grant_units
 ) THEN RAISE(ABORT,'reversal mismatch') END;
END;
CREATE TRIGGER dana_ledger_reversal_apply AFTER INSERT ON dana_ledger_reversal BEGIN
 INSERT INTO dana_review_hold(invoice_id,reason) SELECT NEW.invoice_id,CASE NEW.kind WHEN 'refund' THEN 'refund' ELSE 'dispute' END WHERE NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id);
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'missing reversal hold') END;
END;
CREATE TRIGGER dana_ledger_reversal_no_update BEFORE UPDATE ON dana_ledger_reversal BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER dana_ledger_reversal_no_delete BEFORE DELETE ON dana_ledger_reversal BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
-- Phase-one conservative freeze: no automated debt clearance or new purchase.
CREATE TRIGGER dana_ledger_reversed_owner_invoice BEFORE INSERT ON dana_review_invoice WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE TRIGGER dana_ledger_reversed_owner_grant BEFORE INSERT ON dana_review_grant WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE TRIGGER dana_ledger_reversed_owner_usage BEFORE INSERT ON dana_review_usage WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE VIEW dana_ledger_review_debt AS SELECT r.owner_id,sum(v.debt_units) AS debt_units FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id GROUP BY r.owner_id;
