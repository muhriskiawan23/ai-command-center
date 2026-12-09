-- LOCAL synthetic review fixture. No real refund, chargeback, or accounting posting.
CREATE TABLE company_official_reversal_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_official_settlement_fixture(order_id),
 user_id TEXT NOT NULL,
 original_ref TEXT NOT NULL,
 reversal_ref TEXT NOT NULL UNIQUE CHECK(length(reversal_ref) BETWEEN 1 AND 128),
 kind TEXT NOT NULL CHECK(kind IN ('refund','chargeback')),
 amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN 0 AND 253402300799999),
 source TEXT NOT NULL CHECK(source='synthetic_reversal_fixture')
) STRICT;
CREATE TRIGGER company_official_reversal_replay BEFORE INSERT ON company_official_reversal_fixture
WHEN EXISTS(SELECT 1 FROM company_official_reversal_fixture WHERE order_id=NEW.order_id OR reversal_ref=NEW.reversal_ref)
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_official_reversal_fixture WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND original_ref=NEW.original_ref AND reversal_ref=NEW.reversal_ref AND kind=NEW.kind AND amount_idr=NEW.amount_idr AND observed_ms=NEW.observed_ms AND source=NEW.source)
 THEN RAISE(IGNORE) ELSE RAISE(ABORT,'reversal conflict') END;
END;
CREATE TRIGGER company_official_reversal_guard BEFORE INSERT ON company_official_reversal_fixture
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_official_settlement_fixture s JOIN company_credit_terms t ON t.order_id=s.order_id AND t.user_id=s.user_id WHERE s.order_id=NEW.order_id AND s.user_id=NEW.user_id AND s.receipt_ref=NEW.original_ref AND s.amount_idr=NEW.amount_idr AND s.paid_ms<=NEW.observed_ms AND s.source='synthetic_merchant_fixture')
 THEN RAISE(ABORT,'unmatched full synthetic reversal') END;
 SELECT CASE WHEN NEW.original_ref=NEW.reversal_ref OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture WHERE receipt_ref=NEW.reversal_ref) OR EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE receipt_ref=NEW.reversal_ref)
 THEN RAISE(ABORT,'reversal reference collides') END;
END;
CREATE TRIGGER company_official_reversal_no_update BEFORE UPDATE ON company_official_reversal_fixture
BEGIN SELECT RAISE(ABORT,'immutable reversal evidence'); END;
CREATE TRIGGER company_official_reversal_no_delete BEFORE DELETE ON company_official_reversal_fixture
BEGIN SELECT RAISE(ABORT,'retained reversal evidence'); END;
-- Preserve already incurred costs and reservations. Block ALL new holds on this term,
-- including backdated holds, rather than pretending spent credits are refundable.
CREATE TRIGGER company_official_reversal_hold_fence BEFORE INSERT ON company_credit_holds
WHEN EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_official_reversal_fixture r ON r.order_id=t.order_id WHERE t.term_id=NEW.term_id)
BEGIN SELECT RAISE(ABORT,'reversal review: new holds blocked'); END;
CREATE TRIGGER company_official_reversal_topup_fence BEFORE INSERT ON company_topup_grant_fixture
WHEN EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_official_reversal_fixture r ON r.order_id=t.order_id WHERE t.term_id=NEW.term_id)
 OR EXISTS(SELECT 1 FROM company_official_reversal_fixture r WHERE r.reversal_ref=NEW.receipt_ref)
BEGIN SELECT RAISE(ABORT,'reversal review: topup blocked'); END;
CREATE TRIGGER company_official_reversal_receipt_fence BEFORE INSERT ON company_subscription_receipt_fixture
WHEN EXISTS(SELECT 1 FROM company_official_reversal_fixture r WHERE r.reversal_ref=NEW.receipt_ref)
BEGIN SELECT RAISE(ABORT,'reversal reference reserved'); END;
-- Existing checkpoints remain immutable; any new checkpoint is blocked pending
-- signed-off accounting correction, including a reversal reported for a closed period.
CREATE TRIGGER company_official_reversal_checkpoint_fence BEFORE INSERT ON company_finance_daily_checkpoint
WHEN EXISTS(SELECT 1 FROM company_official_reversal_fixture)
 AND NOT EXISTS(SELECT 1 FROM company_finance_daily_checkpoint c WHERE c.cutoff_ms=NEW.cutoff_ms AND c.snapshot_json=NEW.snapshot_json)
BEGIN SELECT RAISE(ABORT,'reversal accounting reconciliation required'); END;
CREATE VIEW company_official_reversal_review AS
SELECT r.order_id,r.user_id,r.kind,r.amount_idr,r.observed_ms,t.term_id,
 b.grant_units,b.held_units,b.spent_units,b.remaining_units,
 0 AS spendable_units,'review_required' AS disposition
FROM company_official_reversal_fixture r JOIN company_credit_terms t ON t.order_id=r.order_id
 JOIN company_credit_balance b ON b.term_id=t.term_id;
