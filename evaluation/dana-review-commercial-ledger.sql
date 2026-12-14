-- Fresh isolated QA only; never use for real entitlements. Apply after invoice schema.
CREATE TRIGGER dana_ledger_invoice_fence BEFORE INSERT ON dana_review_settlement BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_production_review_candidate c ON c.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.invoice_id=NEW.invoice_id AND i.owner_id=NEW.owner_id AND i.sku=NEW.sku AND i.merchant_id=NEW.merchant_id AND i.provider_reference=NEW.provider_reference AND k.merchant_id=i.merchant_id AND k.attempt_id=i.attempt_id AND k.provider_reference=i.provider_reference AND k.amount_idr=i.amount_idr AND c.attempt_id=i.attempt_id AND c.merchant_id=i.merchant_id AND c.provider_reference=i.provider_reference AND json_extract(c.evidence_json,'$.clientId') IS i.client_id AND json_extract(c.evidence_json,'$.mode') IS i.mode AND json_extract(c.evidence_json,'$.catalogVersion') IS i.catalog_version AND json_extract(c.evidence_json,'$.issuedMs') IS i.issued_ms AND json_extract(c.evidence_json,'$.expiresMs') IS i.expires_ms AND json_type(c.evidence_json,'$.paidAtMs')='integer' AND json_extract(c.evidence_json,'$.paidAtMs')>=i.issued_ms AND json_extract(c.evidence_json,'$.paidAtMs')<i.expires_ms) THEN RAISE(ABORT,'invoice evidence mismatch') END;
END;
CREATE TRIGGER dana_ledger_grant_clock BEFORE INSERT ON dana_review_grant BEGIN
 SELECT CASE WHEN NEW.settled_ms<(SELECT json_extract(evidence_json,'$.paidAtMs') FROM dana_production_review_candidate WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'settlement before payment') END;
END;
CREATE TABLE dana_review_usage (
 request_id TEXT PRIMARY KEY NOT NULL,
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0),
 used_ms INTEGER NOT NULL CHECK(used_ms>=0)
) STRICT;
CREATE TRIGGER dana_usage_guard BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id) THEN RAISE(ABORT,'duplicate usage') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=NEW.invoice_id AND g.owner_id=NEW.owner_id AND NEW.used_ms>=g.starts_ms AND NEW.used_ms<g.ends_ms AND NOT EXISTS(SELECT 1 FROM dana_review_hold h JOIN dana_review_grant held ON held.invoice_id=h.invoice_id WHERE held.owner_id=NEW.owner_id AND held.ends_ms>NEW.used_ms) AND NEW.units<=g.grant_units-COALESCE((SELECT sum(u.units) FROM dana_review_usage u WHERE u.invoice_id=g.invoice_id),0)) THEN RAISE(ABORT,'usage not eligible') END;
END;
CREATE TRIGGER dana_usage_no_update BEFORE UPDATE ON dana_review_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;
CREATE TRIGGER dana_usage_no_delete BEFORE DELETE ON dana_review_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;
CREATE VIEW dana_review_credit_ledger AS
 SELECT invoice_id,owner_id,grant_units AS delta_units,settled_ms AS event_ms,'grant' AS kind,invoice_id AS event_id FROM dana_review_grant
 UNION ALL SELECT invoice_id,owner_id,-units,used_ms,'usage',request_id FROM dana_review_usage;
