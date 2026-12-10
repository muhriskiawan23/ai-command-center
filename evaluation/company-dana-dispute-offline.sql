-- Optional isolated evaluation. No real dispute, refund, cash or journal posting.
-- One unresolved case per order; further events require manual reconciliation.
CREATE TABLE company_dana_dispute_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_offline_posting(invoice_id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, provider_ref TEXT NOT NULL,
 case_ref TEXT NOT NULL CHECK(length(case_ref) BETWEEN 1 AND 128 AND case_ref NOT GLOB '*[^A-Za-z0-9:_-]*'),
 kind TEXT NOT NULL CHECK(kind IN ('partial_refund','chargeback')),
 amount_idr INTEGER NOT NULL CHECK(amount_idr BETWEEN 1 AND 1000000000),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN 0 AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_dispute_observation'),
 UNIQUE(merchant_id,case_ref)
) STRICT;
CREATE TRIGGER company_dana_dispute_guard BEFORE INSERT ON company_dana_dispute_fixture BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id WHERE p.invoice_id=NEW.order_id AND s.merchant_id=NEW.merchant_id AND s.client_id=NEW.client_id AND s.provider_reference=NEW.provider_ref AND NEW.case_ref<>s.provider_reference AND NEW.case_ref<>s.attempt_id AND NEW.observed_ms>=p.posted_ms AND NEW.amount_idr<=s.amount_idr AND (NEW.kind<>'partial_refund' OR NEW.amount_idr<s.amount_idr)) THEN RAISE(ABORT,'dispute scope or amount mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_dispute_fixture d WHERE d.order_id=NEW.order_id OR (d.merchant_id=NEW.merchant_id AND d.case_ref=NEW.case_ref)) THEN CASE WHEN EXISTS(SELECT 1 FROM company_dana_dispute_fixture d WHERE d.order_id=NEW.order_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id AND d.provider_ref=NEW.provider_ref AND d.case_ref=NEW.case_ref AND d.kind=NEW.kind AND d.amount_idr=NEW.amount_idr AND d.observed_ms=NEW.observed_ms AND d.source=NEW.source) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'dispute conflict: manual reconciliation required') END END;
END;
CREATE TRIGGER company_dana_dispute_no_update BEFORE UPDATE ON company_dana_dispute_fixture BEGIN SELECT RAISE(ABORT,'immutable dispute'); END;
CREATE TRIGGER company_dana_dispute_no_delete BEFORE DELETE ON company_dana_dispute_fixture BEGIN SELECT RAISE(ABORT,'retained dispute'); END;
CREATE TRIGGER company_dana_dispute_hold_fence BEFORE INSERT ON company_credit_holds
WHEN EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_dana_dispute_fixture d ON d.order_id=t.order_id WHERE t.term_id=NEW.term_id)
BEGIN SELECT RAISE(ABORT,'dispute review: new holds blocked'); END;
CREATE TRIGGER company_dana_dispute_topup_fence BEFORE INSERT ON company_topup_grant_fixture
WHEN EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_dana_dispute_fixture d ON d.order_id=t.order_id WHERE t.term_id=NEW.term_id)
BEGIN SELECT RAISE(ABORT,'dispute review: topup blocked'); END;
CREATE TRIGGER company_dana_dispute_checkpoint_fence BEFORE INSERT ON company_finance_daily_checkpoint
WHEN EXISTS(SELECT 1 FROM company_dana_dispute_fixture)
BEGIN SELECT RAISE(ABORT,'dispute accounting reconciliation required'); END;
-- Preserve later full-refund evidence, but prevent a second automatic correction.
CREATE TRIGGER company_dana_dispute_full_refund_fence BEFORE INSERT ON company_dana_refund_review_request
WHEN EXISTS(SELECT 1 FROM company_dana_dispute_fixture WHERE order_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'overlapping dispute requires manual reconciliation'); END;
CREATE VIEW company_dana_dispute_review AS
 SELECT d.order_id,s.owner_id,d.kind,d.amount_idr,s.amount_idr AS original_amount_idr,d.observed_ms,
 CASE WHEN f.invoice_id IS NOT NULL OR r.order_id IS NOT NULL THEN 'overlapping_reversal_review' ELSE 'dispute_review' END AS disposition,
 b.remaining_units AS frozen_units,0 AS spendable_units,
 0 AS bank_cash_verified,0 AS accounting_posted,0 AS commercial_entitlement
 FROM company_dana_dispute_fixture d JOIN dana_offline_settlement_candidate s ON s.invoice_id=d.order_id
 JOIN company_credit_terms t ON t.order_id=d.order_id JOIN company_credit_balance b ON b.term_id=t.term_id
 LEFT JOIN dana_sandbox_refund_claims f ON f.invoice_id=d.order_id LEFT JOIN company_official_reversal_fixture r ON r.order_id=d.order_id;
