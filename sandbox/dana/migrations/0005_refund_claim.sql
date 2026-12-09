-- Isolated sandbox candidate only. No remote application or real refund authorization.
CREATE TABLE dana_sandbox_refund_claims (
 invoice_id TEXT PRIMARY KEY REFERENCES dana_sandbox_invoices(id),
 attempt_id TEXT NOT NULL UNIQUE REFERENCES dana_sandbox_attempts(id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL, partner_refund_no TEXT NOT NULL,
 amount_idr INTEGER NOT NULL CHECK(typeof(amount_idr)='integer' AND amount_idr>0),
 claimed_at INTEGER NOT NULL CHECK(typeof(claimed_at)='integer' AND claimed_at>=0),
 UNIQUE(merchant_id,partner_refund_no),
 CHECK(length(partner_refund_no) BETWEEN 1 AND 64 AND partner_refund_no NOT GLOB '*[^A-Za-z0-9._-]*' AND partner_refund_no<>attempt_id AND partner_refund_no<>provider_reference)
);
CREATE TRIGGER dana_refund_claim_guard BEFORE INSERT ON dana_sandbox_refund_claims
WHEN EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=NEW.invoice_id OR r.attempt_id=NEW.attempt_id OR (r.merchant_id=NEW.merchant_id AND r.partner_refund_no=NEW.partner_refund_no)) OR NOT EXISTS (
 SELECT 1 FROM dana_sandbox_invoices i JOIN dana_sandbox_attempts a ON a.invoice_id=i.id
 JOIN dana_sandbox_notify_queries q ON q.attempt_id=a.id
 WHERE i.id=NEW.invoice_id AND a.id=NEW.attempt_id AND a.state='reference_bound'
 AND a.merchant_id=NEW.merchant_id AND a.client_id=NEW.client_id AND a.provider_reference=NEW.provider_reference
 AND q.merchant_id=a.merchant_id AND q.client_id=a.client_id AND q.provider_reference=a.provider_reference
 AND q.state='matched_paid_candidate' AND q.notice_status='00' AND q.paid_at_ms IS NOT NULL
 AND q.amount_idr=i.amount_idr AND NEW.amount_idr=i.amount_idr AND NEW.claimed_at>=q.completed_at
 AND NOT EXISTS(SELECT 1 FROM dana_sandbox_attempts b WHERE b.invoice_id=i.id AND b.id<>a.id AND b.state<>'prepared')
)
BEGIN SELECT RAISE(ABORT,'refund requires matched paid sandbox observation'); END;
CREATE TRIGGER dana_refund_claim_no_update BEFORE UPDATE ON dana_sandbox_refund_claims
BEGIN SELECT RAISE(ABORT,'refund claim immutable'); END;
CREATE TRIGGER dana_refund_claim_no_delete BEFORE DELETE ON dana_sandbox_refund_claims
BEGIN SELECT RAISE(ABORT,'refund claim retained for reconciliation'); END;
