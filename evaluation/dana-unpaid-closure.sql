-- Isolated QA only. Apply after invoice, review settlement and reversal fence.
-- Terminal nonpayment must be independently verified; expiry alone is insufficient.
CREATE TABLE dana_review_unpaid_closure (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL, amount_idr INTEGER NOT NULL,
 evidence_id TEXT NOT NULL UNIQUE, verified_ms INTEGER NOT NULL,
 CHECK(length(evidence_id) BETWEEN 1 AND 128), CHECK(amount_idr>0)
) STRICT;
CREATE TRIGGER dana_unpaid_closure_guard BEFORE INSERT ON dana_review_unpaid_closure BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR evidence_id=NEW.evidence_id) OR NOT EXISTS(
 SELECT 1 FROM dana_review_invoice i WHERE i.invoice_id=NEW.invoice_id AND i.merchant_id=NEW.merchant_id AND i.client_id=NEW.client_id AND i.attempt_id=NEW.attempt_id AND i.provider_reference=NEW.provider_reference AND i.amount_idr=NEW.amount_idr AND NEW.verified_ms>=i.expires_ms
 AND NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=i.invoice_id OR (c.merchant_id=i.merchant_id AND (c.attempt_id=i.attempt_id OR c.provider_reference=i.provider_reference)))
 AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id)
 ) THEN RAISE(ABORT,'unpaid closure not eligible') END;
END;
CREATE TRIGGER dana_unpaid_closure_no_update BEFORE UPDATE ON dana_review_unpaid_closure BEGIN SELECT RAISE(ABORT,'immutable unpaid closure'); END;
CREATE TRIGGER dana_unpaid_closure_no_delete BEFORE DELETE ON dana_review_unpaid_closure BEGIN SELECT RAISE(ABORT,'immutable unpaid closure'); END;
-- Keep late contradictory claims reviewable, but never grant from a closed invoice.
CREATE TRIGGER dana_closed_invoice_candidate_fence BEFORE INSERT ON dana_production_review_candidate WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND (attempt_id=NEW.attempt_id OR provider_reference=NEW.provider_reference))) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
CREATE TRIGGER dana_closed_invoice_settlement_fence BEFORE INSERT ON dana_review_settlement WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND provider_reference=NEW.provider_reference)) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
DROP TRIGGER dana_invoice_insert_guard;
CREATE TRIGGER dana_invoice_insert_guard BEFORE INSERT ON dana_review_invoice BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id OR attempt_id=NEW.attempt_id) THEN RAISE(ABORT,'duplicate invoice') END;
 SELECT CASE WHEN NEW.provider_reference IS NOT NULL THEN RAISE(ABORT,'bind after create') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.owner_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id) AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure x WHERE x.invoice_id=i.invoice_id)) THEN RAISE(ABORT,'unresolved order') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id) THEN RAISE(ABORT,'closed invoice conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms AND s.sku='basic' AND NEW.sku='pro') THEN RAISE(ABORT,'cross plan') END;
END;
CREATE TRIGGER dana_closed_conflict_grant_fence BEFORE INSERT ON dana_review_grant WHEN EXISTS(
 SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
CREATE TRIGGER dana_closed_conflict_usage_fence BEFORE INSERT ON dana_review_usage WHEN EXISTS(
 SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
