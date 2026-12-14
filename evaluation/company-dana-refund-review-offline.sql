-- Evaluation only: install on a fresh isolated fixture after posting and reversal register.
-- Refund response candidates are NOT bank confirmation, cash movement or posted corrections.
CREATE TABLE company_dana_refund_install_guard(ok INTEGER NOT NULL CHECK(ok=1)) STRICT;
INSERT INTO company_dana_refund_install_guard SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_sandbox_invoices) AND NOT EXISTS(SELECT 1 FROM company_official_reversal_fixture) AND NOT EXISTS(SELECT 1 FROM company_reversal_correction_register) THEN 1 ELSE 0 END;
DROP TABLE company_dana_refund_install_guard;
CREATE TABLE company_dana_refund_review_request (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_offline_posting(invoice_id),
 retained_ms INTEGER NOT NULL CHECK(retained_ms BETWEEN 0 AND 253399708799999)
) STRICT;
CREATE VIEW company_dana_refund_review_basis AS
 SELECT p.invoice_id,s.owner_id AS user_id,f.receipt_ref AS original_ref,'dana-refund:'||p.invoice_id AS reversal_ref,
 c.amount_idr,o.observed_at AS observed_ms,o.refunded_at AS provider_refunded_ms
 FROM company_dana_offline_posting p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id
 JOIN company_official_settlement_fixture f ON f.order_id=p.invoice_id AND f.user_id=s.owner_id AND f.amount_idr=s.amount_idr AND f.paid_ms=s.paid_ms
 JOIN dana_sandbox_refund_claims c ON c.invoice_id=p.invoice_id AND c.attempt_id=s.attempt_id AND c.merchant_id=s.merchant_id AND c.client_id=s.client_id AND c.provider_reference=s.provider_reference AND c.amount_idr=s.amount_idr
 JOIN dana_sandbox_refund_observations o ON o.invoice_id=c.invoice_id AND o.merchant_id=c.merchant_id AND o.partner_refund_no=c.partner_refund_no
 WHERE o.state='refund_response_candidate' AND o.provider_refund_no IS NOT NULL AND o.refunded_at>=s.paid_ms AND o.observed_at>=p.posted_ms;
CREATE TRIGGER company_dana_refund_request_guard BEFORE INSERT ON company_dana_refund_review_request
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_refund_review_basis b WHERE b.invoice_id=NEW.invoice_id AND b.observed_ms<=NEW.retained_ms) THEN RAISE(ABORT,'matched refund response candidate required') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_refund_review_request WHERE invoice_id=NEW.invoice_id AND retained_ms<=NEW.retained_ms) THEN RAISE(IGNORE) END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_refund_review_request WHERE invoice_id=NEW.invoice_id) OR EXISTS(SELECT 1 FROM company_official_reversal_fixture WHERE order_id=NEW.invoice_id OR reversal_ref='dana-refund:'||NEW.invoice_id) THEN RAISE(ABORT,'refund review conflict') END;
END;
CREATE TRIGGER company_dana_refund_request_no_update BEFORE UPDATE ON company_dana_refund_review_request BEGIN SELECT RAISE(ABORT,'immutable refund review'); END;
CREATE TRIGGER company_dana_refund_request_no_delete BEFORE DELETE ON company_dana_refund_review_request BEGIN SELECT RAISE(ABORT,'retained refund review'); END;
CREATE TRIGGER company_dana_reversal_scope BEFORE INSERT ON company_official_reversal_fixture
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id) OR substr(NEW.reversal_ref,1,12)='dana-refund:'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_refund_review_request r JOIN company_dana_refund_review_basis b ON b.invoice_id=r.invoice_id WHERE r.invoice_id=NEW.order_id AND NEW.user_id=b.user_id AND NEW.original_ref=b.original_ref AND NEW.reversal_ref=b.reversal_ref AND NEW.kind='refund' AND NEW.amount_idr=b.amount_idr AND NEW.observed_ms=b.observed_ms AND NEW.source='synthetic_reversal_fixture') THEN RAISE(ABORT,'DANA refund review bridge required') END;
END;
CREATE TRIGGER company_dana_refund_request_apply AFTER INSERT ON company_dana_refund_review_request
BEGIN
 INSERT INTO company_official_reversal_fixture SELECT invoice_id,user_id,original_ref,reversal_ref,'refund',amount_idr,observed_ms,'synthetic_reversal_fixture' FROM company_dana_refund_review_basis WHERE invoice_id=NEW.invoice_id;
 INSERT INTO company_reversal_correction_register SELECT order_id,user_id,reversal_ref,observed_ms,gross_micro_usd,earned_micro_usd,gross_micro_usd-earned_micro_usd FROM company_reversal_expected_correction WHERE order_id=NEW.invoice_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_refund_review_basis b JOIN company_official_reversal_fixture r ON r.order_id=b.invoice_id AND r.user_id=b.user_id AND r.original_ref=b.original_ref AND r.reversal_ref=b.reversal_ref AND r.amount_idr=b.amount_idr AND r.observed_ms=b.observed_ms AND r.kind='refund' AND r.source='synthetic_reversal_fixture' JOIN company_reversal_expected_correction e ON e.order_id=r.order_id JOIN company_reversal_correction_register c ON c.order_id=e.order_id AND c.user_id=e.user_id AND c.reversal_ref=e.reversal_ref AND c.effective_ms=e.observed_ms AND c.gross_micro_usd=e.gross_micro_usd AND c.earned_micro_usd=e.earned_micro_usd AND c.deferred_micro_usd=e.gross_micro_usd-e.earned_micro_usd WHERE b.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'refund review readback mismatch') END;
END;
CREATE TRIGGER company_dana_refund_reserved_receipt BEFORE INSERT ON company_subscription_receipt_fixture WHEN substr(NEW.receipt_ref,1,12)='dana-refund:' BEGIN SELECT RAISE(ABORT,'refund review reference reserved'); END;
CREATE TRIGGER company_dana_refund_reserved_topup BEFORE INSERT ON company_topup_grant_fixture WHEN substr(NEW.receipt_ref,1,12)='dana-refund:' BEGIN SELECT RAISE(ABORT,'refund review reference reserved'); END;
CREATE VIEW company_dana_refund_review_status AS
 SELECT c.invoice_id,i.owner_id,c.amount_idr,o.state AS observation_state,
 CASE WHEN p.invoice_id IS NULL THEN 'unposted_payment_review' WHEN r.invoice_id IS NOT NULL THEN 'correction_proposal_retained' ELSE 'refund_hold' END AS disposition,
 0 AS commercial_entitlement,0 AS bank_cash_verified,0 AS accounting_posted
 FROM dana_sandbox_refund_claims c JOIN dana_sandbox_invoices i ON i.id=c.invoice_id
 LEFT JOIN dana_sandbox_refund_observations o ON o.invoice_id=c.invoice_id LEFT JOIN company_dana_offline_posting p ON p.invoice_id=c.invoice_id LEFT JOIN company_dana_refund_review_request r ON r.invoice_id=c.invoice_id;
