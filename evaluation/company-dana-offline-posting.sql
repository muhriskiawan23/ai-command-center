-- Evaluation only. Install in a fresh, isolated SQLite database AFTER the six
-- DANA sandbox migrations, dana-offline-atomic-settlement.sql, company-expense-
-- ledger-offline.sql and company-official-invoice-offline.sql. No public routes.
-- Synthetic receipt/term only; never evidence of collected cash or live credit.
CREATE TABLE company_dana_eval_install_guard(ok INTEGER CHECK(ok=1)) STRICT;
INSERT INTO company_dana_eval_install_guard SELECT CASE WHEN
 NOT EXISTS(SELECT 1 FROM dana_sandbox_invoices)
 AND NOT EXISTS(SELECT 1 FROM company_official_invoice_fixture)
 AND NOT EXISTS(SELECT 1 FROM company_official_settlement_fixture)
 AND NOT EXISTS(SELECT 1 FROM company_credit_terms)
 AND NOT EXISTS(SELECT 1 FROM company_subscription_receipt_fixture)
 THEN 1 ELSE 0 END;
DROP TABLE company_dana_eval_install_guard;

CREATE TABLE company_dana_offline_posting (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_offline_settlement_candidate(invoice_id),
 posted_ms INTEGER NOT NULL CHECK(posted_ms BETWEEN 0 AND 253399708799999)
) STRICT;
CREATE TRIGGER company_dana_quote_before_order BEFORE INSERT ON company_official_invoice_fixture
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id)
BEGIN SELECT RAISE(ABORT,'DANA invoice already issued; quote cannot be recreated'); END;
CREATE TRIGGER company_dana_order_requires_quote BEFORE INSERT ON dana_sandbox_invoices
BEGIN
 SELECT CASE WHEN length(NEW.id) NOT BETWEEN 1 AND 115 OR NEW.id GLOB '*[^A-Za-z0-9:_-]*'
 OR NOT EXISTS(SELECT 1 FROM company_official_invoice_fixture q WHERE q.order_id=NEW.id AND q.user_id=NEW.owner_id AND q.amount_idr=NEW.amount_idr AND q.issued_ms=NEW.created_at AND q.expires_ms=NEW.expires_at)
 OR EXISTS(SELECT 1 FROM company_official_settlement_fixture WHERE order_id=NEW.id OR receipt_ref='dana-offline:'||NEW.id)
 OR EXISTS(SELECT 1 FROM company_credit_terms WHERE order_id=NEW.id)
 OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture WHERE order_id=NEW.id OR receipt_ref='dana-offline:'||NEW.id)
 OR EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE order_id=NEW.id OR receipt_ref='dana-offline:'||NEW.id)
 THEN RAISE(ABORT,'DANA order requires unused matching official quote') END;
END;
CREATE TRIGGER company_dana_posting_guard BEFORE INSERT ON company_dana_offline_posting
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_offline_settlement_candidate s JOIN company_official_invoice_fixture q ON q.order_id=s.invoice_id
 WHERE s.invoice_id=NEW.invoice_id AND q.user_id=s.owner_id AND q.sku=s.sku AND q.catalog_version=s.catalog_version
 AND q.amount_idr=s.amount_idr AND q.issued_ms=s.issued_ms AND q.expires_ms=s.expires_ms AND NEW.posted_ms>=s.committed_ms
 AND NOT EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=s.invoice_id))
 THEN RAISE(ABORT,'DANA posting lacks matched quote or is held') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_offline_posting WHERE invoice_id=NEW.invoice_id AND posted_ms<=NEW.posted_ms) THEN RAISE(IGNORE) END;
 -- A later service term may not leapfrog an earlier unposted paid order.
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_offline_service_schedule p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id
 WHERE p.invoice_id=NEW.invoice_id AND p.owner_id=s.owner_id AND p.sku=s.sku
 AND p.starts_ms=MAX(s.paid_ms,COALESCE((SELECT MAX(t.ends_ms) FROM company_credit_terms t WHERE t.user_id=s.owner_id),0)))
 OR EXISTS(SELECT 1 FROM dana_offline_service_schedule earlier JOIN dana_offline_service_schedule current ON current.invoice_id=NEW.invoice_id
 WHERE earlier.owner_id=current.owner_id AND earlier.starts_ms<current.starts_ms AND earlier.ends_ms> (SELECT paid_ms FROM dana_offline_settlement_candidate WHERE invoice_id=current.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM company_dana_offline_posting x WHERE x.invoice_id=earlier.invoice_id))
 THEN RAISE(ABORT,'DANA service schedule reconciliation required') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_offline_service_schedule current JOIN dana_offline_service_schedule prior ON prior.owner_id=current.owner_id AND prior.starts_ms<current.starts_ms
 JOIN dana_sandbox_refund_claims r ON r.invoice_id=prior.invoice_id
 JOIN dana_offline_settlement_candidate s ON s.invoice_id=current.invoice_id
 WHERE current.invoice_id=NEW.invoice_id AND prior.ends_ms>s.paid_ms)
 THEN RAISE(ABORT,'earlier refund-held period requires reconciliation') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_offline_posting WHERE invoice_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM company_official_settlement_fixture WHERE order_id=NEW.invoice_id OR receipt_ref='dana-offline:'||NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM company_credit_terms WHERE order_id=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture WHERE order_id=NEW.invoice_id OR receipt_ref='dana-offline:'||NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE order_id=NEW.invoice_id OR receipt_ref='dana-offline:'||NEW.invoice_id)
 THEN RAISE(ABORT,'DANA posting conflict') END;
END;
CREATE TRIGGER company_dana_posting_no_update BEFORE UPDATE ON company_dana_offline_posting
BEGIN SELECT RAISE(ABORT,'immutable DANA posting'); END;
CREATE TRIGGER company_dana_posting_no_delete BEFORE DELETE ON company_dana_offline_posting
BEGIN SELECT RAISE(ABORT,'retained DANA posting'); END;

-- Prevent the legacy synthetic settlement entry point from bypassing the bridge.
CREATE TRIGGER company_dana_settlement_scope BEFORE INSERT ON company_official_settlement_fixture
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id) OR substr(NEW.receipt_ref,1,13)='dana-offline:'
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id
 WHERE p.invoice_id=NEW.order_id AND NEW.user_id=s.owner_id AND NEW.amount_idr=s.amount_idr AND NEW.paid_ms=s.paid_ms
 AND NEW.receipt_ref='dana-offline:'||p.invoice_id AND NEW.source='synthetic_merchant_fixture'
 AND NOT EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=p.invoice_id)) THEN RAISE(ABORT,'DANA settlement bridge required') END;
END;
CREATE TRIGGER company_dana_term_scope BEFORE INSERT ON company_credit_terms
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id JOIN company_official_invoice_fixture q ON q.order_id=p.invoice_id JOIN dana_offline_service_schedule schedule ON schedule.invoice_id=p.invoice_id
 WHERE p.invoice_id=NEW.order_id AND NEW.term_id='official:'||p.invoice_id AND NEW.user_id=q.user_id AND NEW.sku=q.sku AND NEW.grant_units=q.grant_units AND NEW.starts_ms=schedule.starts_ms AND NEW.ends_ms=schedule.ends_ms)
 THEN RAISE(ABORT,'DANA term bridge required') END; END;
CREATE TRIGGER company_dana_receipt_scope BEFORE INSERT ON company_subscription_receipt_fixture
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id) OR substr(NEW.receipt_ref,1,13)='dana-offline:'
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN company_official_settlement_fixture s ON s.order_id=p.invoice_id
 WHERE p.invoice_id=NEW.order_id AND s.user_id=NEW.user_id AND s.receipt_ref=NEW.receipt_ref AND s.paid_ms=NEW.paid_ms)
 THEN RAISE(ABORT,'DANA receipt bridge required') END; END;

-- One statement invokes the existing synthetic settlement trigger. Explicit
-- readback aborts the statement if an outer conflict policy suppresses a write.
CREATE TRIGGER company_dana_posting_apply AFTER INSERT ON company_dana_offline_posting
BEGIN
 INSERT INTO company_official_settlement_fixture(order_id,user_id,receipt_ref,amount_idr,paid_ms,source)
 SELECT s.invoice_id,s.owner_id,'dana-offline:'||s.invoice_id,s.amount_idr,s.paid_ms,'synthetic_merchant_fixture'
 FROM dana_offline_settlement_candidate s WHERE s.invoice_id=NEW.invoice_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_official_settlement_fixture f JOIN company_credit_terms t ON t.order_id=f.order_id JOIN company_subscription_receipt_fixture r ON r.order_id=f.order_id JOIN company_official_invoice_fixture q ON q.order_id=f.order_id JOIN dana_offline_settlement_candidate s ON s.invoice_id=f.order_id JOIN dana_offline_service_schedule schedule ON schedule.invoice_id=f.order_id
 WHERE f.order_id=NEW.invoice_id AND f.user_id=q.user_id AND f.receipt_ref='dana-offline:'||f.order_id AND f.source='synthetic_merchant_fixture' AND f.amount_idr=q.amount_idr AND f.paid_ms=s.paid_ms
 AND t.term_id='official:'||f.order_id AND t.user_id=q.user_id AND t.sku=q.sku AND t.grant_units=q.grant_units AND t.starts_ms=schedule.starts_ms AND t.ends_ms=schedule.ends_ms
 AND r.user_id=q.user_id AND r.receipt_ref=f.receipt_ref AND r.paid_ms=f.paid_ms AND json_extract(r.record_json,'$.payment.source')='synthetic_merchant_fixture' AND json_extract(r.record_json,'$.term.startMs')=t.starts_ms AND json_extract(r.record_json,'$.term.endMs')=t.ends_ms)
 THEN RAISE(ABORT,'DANA atomic posting readback mismatch') END;
END;

-- A refund claim freezes NEW holds and top-ups, never discards history.
-- Previously reserved work still requires reconciliation, not automatic reversal.
CREATE TRIGGER company_dana_refund_hold_fence BEFORE INSERT ON company_credit_holds
WHEN EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_dana_offline_posting p ON p.invoice_id=t.order_id JOIN dana_sandbox_refund_claims r ON r.invoice_id=p.invoice_id WHERE t.term_id=NEW.term_id)
BEGIN SELECT RAISE(ABORT,'DANA refund hold: new credit reservation disabled'); END;
CREATE TRIGGER company_dana_topup_fence BEFORE INSERT ON company_topup_grant_fixture
WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id) OR substr(NEW.receipt_ref,1,13)='dana-offline:'
 OR EXISTS(SELECT 1 FROM company_credit_terms t JOIN company_dana_offline_posting p ON p.invoice_id=t.order_id JOIN dana_sandbox_refund_claims r ON r.invoice_id=p.invoice_id WHERE t.term_id=NEW.term_id)
BEGIN SELECT RAISE(ABORT,'DANA topup unavailable'); END;
CREATE TRIGGER company_dana_refund_checkpoint_fence BEFORE INSERT ON company_finance_daily_checkpoint
WHEN EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN dana_sandbox_refund_claims r ON r.invoice_id=p.invoice_id)
BEGIN SELECT RAISE(ABORT,'DANA refund requires accounting reconciliation'); END;
CREATE VIEW company_dana_offline_posting_status AS
 SELECT p.invoice_id,p.posted_ms,t.term_id,t.user_id,t.sku,t.grant_units,
 CASE WHEN r.invoice_id IS NOT NULL THEN 'refund_hold' ELSE 'synthetic_posted' END AS disposition,
 CASE WHEN r.invoice_id IS NOT NULL THEN 0 ELSE b.remaining_units END AS simulated_available_units,
 0 AS commercial_entitlement
 FROM company_dana_offline_posting p JOIN company_credit_terms t ON t.order_id=p.invoice_id
 JOIN company_credit_balance b ON b.term_id=t.term_id LEFT JOIN dana_sandbox_refund_claims r ON r.invoice_id=p.invoice_id;
