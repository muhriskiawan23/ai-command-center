-- REVIEW ONLY. Fresh isolated database, no customer credit tables, no deployment.
CREATE TABLE midtrans_review_identity (id INTEGER PRIMARY KEY CHECK(id=1),service TEXT NOT NULL CHECK(service='bor-midtrans-commercial-review-v1')) STRICT;
INSERT INTO midtrans_review_identity VALUES(1,'bor-midtrans-commercial-review-v1');
CREATE TABLE midtrans_review_invoice (
 order_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,request_id TEXT NOT NULL,merchant_id TEXT NOT NULL,
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),catalog_version TEXT NOT NULL,
 amount_idr INTEGER NOT NULL CHECK(amount_idr>0),grant_units INTEGER NOT NULL CHECK(grant_units>0),
 issued_ms INTEGER NOT NULL CHECK(issued_ms>0),expires_ms INTEGER NOT NULL CHECK(expires_ms=issued_ms+900000),
 UNIQUE(owner_id,request_id)
) STRICT;
CREATE TABLE midtrans_review_dispatch (order_id TEXT PRIMARY KEY REFERENCES midtrans_review_invoice(order_id),dispatch_ms INTEGER NOT NULL) STRICT;
CREATE TABLE midtrans_review_checkout (order_id TEXT PRIMARY KEY REFERENCES midtrans_review_dispatch(order_id),redirect_url TEXT NOT NULL) STRICT;
CREATE TABLE midtrans_review_paid_evidence (
 order_id TEXT PRIMARY KEY REFERENCES midtrans_review_dispatch(order_id),transaction_id TEXT NOT NULL UNIQUE,merchant_id TEXT NOT NULL,amount_idr INTEGER NOT NULL,
 paid_ms INTEGER NOT NULL,verified_ms INTEGER NOT NULL CHECK(verified_ms>=paid_ms),
 notice_hash TEXT NOT NULL CHECK(length(notice_hash)=64),status_hash TEXT NOT NULL CHECK(length(status_hash)=64)
) STRICT;
CREATE TABLE midtrans_review_hold (order_id TEXT PRIMARY KEY REFERENCES midtrans_review_invoice(order_id),reason TEXT NOT NULL CHECK(reason IN ('refund','partial_refund','chargeback','partial_chargeback','conflict'))) STRICT;
-- This is a candidate receipt, not a wallet/entitlement. Trigger inserts it
-- atomically with the independent and verified evidence; no production grant.
CREATE TABLE midtrans_review_candidate_receipt (
 order_id TEXT PRIMARY KEY REFERENCES midtrans_review_paid_evidence(order_id),owner_id TEXT NOT NULL,transaction_id TEXT NOT NULL UNIQUE,amount_idr INTEGER NOT NULL,grant_units INTEGER NOT NULL,verified_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER midtrans_review_dispatch_guard BEFORE INSERT ON midtrans_review_dispatch BEGIN
 SELECT RAISE(ABORT,'invalid dispatch window') WHERE NOT EXISTS(SELECT 1 FROM midtrans_review_invoice i WHERE i.order_id=NEW.order_id AND NEW.dispatch_ms>=i.issued_ms AND NEW.dispatch_ms<i.expires_ms AND NOT EXISTS(SELECT 1 FROM midtrans_review_hold h WHERE h.order_id=i.order_id));
END;
CREATE TRIGGER midtrans_review_paid_guard BEFORE INSERT ON midtrans_review_paid_evidence BEGIN
 SELECT RAISE(ABORT,'invalid paid evidence') WHERE NOT EXISTS(SELECT 1 FROM midtrans_review_invoice i JOIN midtrans_review_dispatch d USING(order_id) WHERE i.order_id=NEW.order_id AND i.merchant_id=NEW.merchant_id AND i.amount_idr=NEW.amount_idr AND NEW.paid_ms>=d.dispatch_ms AND NEW.paid_ms<i.expires_ms AND NOT EXISTS(SELECT 1 FROM midtrans_review_hold h WHERE h.order_id=i.order_id));
END;
CREATE TRIGGER midtrans_review_receipt_guard BEFORE INSERT ON midtrans_review_candidate_receipt BEGIN
 SELECT RAISE(ABORT,'invalid candidate receipt') WHERE NOT EXISTS(SELECT 1 FROM midtrans_review_invoice i JOIN midtrans_review_paid_evidence e USING(order_id) WHERE i.order_id=NEW.order_id AND i.owner_id=NEW.owner_id AND e.transaction_id=NEW.transaction_id AND i.amount_idr=NEW.amount_idr AND i.grant_units=NEW.grant_units AND e.verified_ms=NEW.verified_ms AND NOT EXISTS(SELECT 1 FROM midtrans_review_hold h WHERE h.order_id=i.order_id));
END;
CREATE TRIGGER midtrans_review_paid_apply AFTER INSERT ON midtrans_review_paid_evidence BEGIN
 INSERT INTO midtrans_review_candidate_receipt SELECT i.order_id,i.owner_id,NEW.transaction_id,i.amount_idr,i.grant_units,NEW.verified_ms FROM midtrans_review_invoice i WHERE i.order_id=NEW.order_id;
END;
CREATE TRIGGER midtrans_review_identity_update_guard BEFORE UPDATE ON midtrans_review_identity BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_identity_delete_guard BEFORE DELETE ON midtrans_review_identity BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_identity_replace_guard BEFORE INSERT ON midtrans_review_identity WHEN EXISTS(SELECT 1 FROM midtrans_review_identity WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_invoice_update_guard BEFORE UPDATE ON midtrans_review_invoice BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_invoice_delete_guard BEFORE DELETE ON midtrans_review_invoice BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_invoice_replace_guard BEFORE INSERT ON midtrans_review_invoice WHEN EXISTS(SELECT 1 FROM midtrans_review_invoice WHERE order_id=NEW.order_id OR (owner_id=NEW.owner_id AND request_id=NEW.request_id)) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_dispatch_update_guard BEFORE UPDATE ON midtrans_review_dispatch BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_dispatch_delete_guard BEFORE DELETE ON midtrans_review_dispatch BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_dispatch_replace_guard BEFORE INSERT ON midtrans_review_dispatch WHEN EXISTS(SELECT 1 FROM midtrans_review_dispatch WHERE order_id=NEW.order_id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_checkout_update_guard BEFORE UPDATE ON midtrans_review_checkout BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_checkout_delete_guard BEFORE DELETE ON midtrans_review_checkout BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_checkout_replace_guard BEFORE INSERT ON midtrans_review_checkout WHEN EXISTS(SELECT 1 FROM midtrans_review_checkout WHERE order_id=NEW.order_id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_paid_evidence_update_guard BEFORE UPDATE ON midtrans_review_paid_evidence BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_paid_evidence_delete_guard BEFORE DELETE ON midtrans_review_paid_evidence BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_paid_evidence_replace_guard BEFORE INSERT ON midtrans_review_paid_evidence WHEN EXISTS(SELECT 1 FROM midtrans_review_paid_evidence WHERE order_id=NEW.order_id OR transaction_id=NEW.transaction_id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_hold_update_guard BEFORE UPDATE ON midtrans_review_hold BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_hold_delete_guard BEFORE DELETE ON midtrans_review_hold BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_hold_replace_guard BEFORE INSERT ON midtrans_review_hold WHEN EXISTS(SELECT 1 FROM midtrans_review_hold WHERE order_id=NEW.order_id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
CREATE TRIGGER midtrans_review_candidate_receipt_update_guard BEFORE UPDATE ON midtrans_review_candidate_receipt BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_candidate_receipt_delete_guard BEFORE DELETE ON midtrans_review_candidate_receipt BEGIN SELECT RAISE(ABORT,'immutable review record'); END;
CREATE TRIGGER midtrans_review_candidate_receipt_replace_guard BEFORE INSERT ON midtrans_review_candidate_receipt WHEN EXISTS(SELECT 1 FROM midtrans_review_candidate_receipt WHERE order_id=NEW.order_id OR transaction_id=NEW.transaction_id) BEGIN SELECT RAISE(ABORT,'immutable duplicate record'); END;
