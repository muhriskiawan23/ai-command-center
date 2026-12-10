-- Evaluation only; never apply remotely without review.
-- Claims are immutable and unique per merchant/attempt and merchant/reference.
CREATE TABLE dana_production_review_claim (
 merchant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 invoice_id TEXT NOT NULL UNIQUE, amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 PRIMARY KEY(merchant_id,attempt_id), UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TABLE dana_production_review_candidate (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id),
 merchant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 CHECK(json_extract(evidence_json,'$.commercialEntitlement') IS 0),
 CHECK(json_extract(evidence_json,'$.authorization') IS 'not_granted'),
 CHECK(json_extract(evidence_json,'$.invoiceId') IS invoice_id),
 CHECK(json_extract(evidence_json,'$.merchantId') IS merchant_id),
 CHECK(json_extract(evidence_json,'$.attemptId') IS attempt_id),
 CHECK(json_extract(evidence_json,'$.providerReference') IS provider_reference)
) STRICT;
CREATE TRIGGER dana_review_candidate_guard BEFORE INSERT ON dana_production_review_candidate
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=NEW.invoice_id AND c.merchant_id=NEW.merchant_id AND c.attempt_id=NEW.attempt_id AND c.provider_reference=NEW.provider_reference AND c.amount_idr=json_extract(NEW.evidence_json,'$.amountIdr')) THEN RAISE(ABORT,'claim mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_production_review_candidate c WHERE c.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'candidate already exists') END;
END;
CREATE TRIGGER dana_review_claim_insert_guard BEFORE INSERT ON dana_production_review_claim
WHEN EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=NEW.invoice_id OR (c.merchant_id=NEW.merchant_id AND (c.attempt_id=NEW.attempt_id OR c.provider_reference=NEW.provider_reference)))
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER dana_review_claim_no_update BEFORE UPDATE ON dana_production_review_claim BEGIN SELECT RAISE(ABORT,'immutable claim'); END;
CREATE TRIGGER dana_review_claim_no_delete BEFORE DELETE ON dana_production_review_claim BEGIN SELECT RAISE(ABORT,'immutable claim'); END;
CREATE TRIGGER dana_review_candidate_no_update BEFORE UPDATE ON dana_production_review_candidate BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER dana_review_candidate_no_delete BEFORE DELETE ON dana_production_review_candidate BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TABLE dana_review_recovery (invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id),attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 6),lease_until_ms INTEGER NOT NULL,next_ms INTEGER NOT NULL CHECK(next_ms>=lease_until_ms),token TEXT NOT NULL) STRICT;
