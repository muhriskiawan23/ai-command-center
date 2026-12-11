-- Evaluation only; apply after dana-production-review-inbox.sql, never remotely without review.
CREATE TABLE dana_review_settlement (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_candidate(invoice_id),
 merchant_id TEXT NOT NULL, provider_reference TEXT NOT NULL, owner_id TEXT NOT NULL, sku TEXT NOT NULL,
 UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TABLE dana_review_grant (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_settlement(invoice_id),
 owner_id TEXT NOT NULL, grant_units INTEGER NOT NULL CHECK(grant_units>0),
 starts_ms INTEGER NOT NULL, ends_ms INTEGER NOT NULL CHECK(ends_ms>starts_ms), settled_ms INTEGER NOT NULL CHECK(settled_ms>=0 AND starts_ms>=settled_ms)
) STRICT;
CREATE TABLE dana_review_hold (invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id), reason TEXT NOT NULL CHECK(reason IN ('refund','dispute'))) STRICT;
CREATE TRIGGER dana_hold_no_update BEFORE UPDATE ON dana_review_hold BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_hold_no_delete BEFORE DELETE ON dana_review_hold BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_hold_no_replace BEFORE INSERT ON dana_review_hold WHEN EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_settlement_guard BEFORE INSERT ON dana_review_settlement
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id OR (s.merchant_id=NEW.merchant_id AND s.provider_reference=NEW.provider_reference)) THEN RAISE(ABORT,'already settled') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_production_review_candidate c WHERE c.invoice_id=NEW.invoice_id AND c.merchant_id=NEW.merchant_id AND c.provider_reference=NEW.provider_reference AND json_extract(c.evidence_json,'$.ownerId') IS NEW.owner_id AND json_extract(c.evidence_json,'$.sku') IS NEW.sku) THEN RAISE(ABORT,'evidence mismatch') END;
END;
CREATE TRIGGER dana_grant_guard BEFORE INSERT ON dana_review_grant
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'refund hold') END;
 -- Downgrade is queued behind every paid period; active Basic to Pro requires a separate prorated contract.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.settled_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement o ON o.invoice_id=g.invoice_id JOIN dana_review_settlement n ON n.invoice_id=NEW.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.settled_ms AND o.sku='basic' AND n.sku='pro') THEN RAISE(ABORT,'cross plan') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'already granted') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id AND s.owner_id=NEW.owner_id AND NEW.grant_units=CASE s.sku WHEN 'basic' THEN 500000 WHEN 'pro' THEN 2000000 END) THEN RAISE(ABORT,'grant mismatch') END;
 SELECT CASE WHEN NEW.ends_ms-NEW.starts_ms<>2592000000 OR NEW.starts_ms<>max(NEW.settled_ms,COALESCE((SELECT max(g.ends_ms) FROM dana_review_grant g WHERE g.owner_id=NEW.owner_id),0)) THEN RAISE(ABORT,'bad period') END;
END;
CREATE TRIGGER dana_settlement_no_update BEFORE UPDATE ON dana_review_settlement BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER dana_settlement_no_delete BEFORE DELETE ON dana_review_settlement BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER dana_grant_no_update BEFORE UPDATE ON dana_review_grant BEGIN SELECT RAISE(ABORT,'immutable grant'); END;
CREATE TRIGGER dana_grant_no_delete BEFORE DELETE ON dana_review_grant BEGIN SELECT RAISE(ABORT,'immutable grant'); END;
