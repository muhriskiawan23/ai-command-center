-- Sandbox only; no production ledger or entitlement changes.
CREATE TABLE dana_sandbox_notify_queries (
 attempt_id TEXT PRIMARY KEY REFERENCES dana_sandbox_attempts(id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 external_day TEXT NOT NULL, external_id TEXT NOT NULL,
 notice_status TEXT NOT NULL CHECK(notice_status IN ('00','05')),
 provider_reference TEXT NOT NULL,
 amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 claimed_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'claimed' CHECK(state IN ('claimed','review','matched_paid_candidate','matched_cancelled')),
 completed_at INTEGER,
 UNIQUE(merchant_id,client_id,external_day,external_id),
 CHECK((state='claimed' AND completed_at IS NULL) OR (state!='claimed' AND completed_at>=claimed_at AND completed_at IS NOT NULL))
);
CREATE TRIGGER dana_notify_query_insert_guard BEFORE INSERT ON dana_sandbox_notify_queries
WHEN NEW.state!='claimed' OR NEW.completed_at IS NOT NULL OR NOT EXISTS (
 SELECT 1 FROM dana_sandbox_attempts a JOIN dana_sandbox_invoices i ON i.id=a.invoice_id
 WHERE a.id=NEW.attempt_id AND a.merchant_id=NEW.merchant_id AND a.client_id=NEW.client_id
 AND a.state='reference_bound' AND a.provider_reference=NEW.provider_reference AND i.amount_idr=NEW.amount_idr
 AND NEW.claimed_at>=a.updated_at
) OR EXISTS (
 SELECT 1 FROM dana_sandbox_attempts WHERE merchant_id=NEW.merchant_id AND client_id=NEW.client_id
 AND external_day=NEW.external_day AND external_id=NEW.external_id
)
BEGIN SELECT RAISE(ABORT,'sandbox query scope invalid'); END;
CREATE TRIGGER dana_attempt_external_query_guard BEFORE INSERT ON dana_sandbox_attempts
WHEN EXISTS(SELECT 1 FROM dana_sandbox_notify_queries WHERE merchant_id=NEW.merchant_id AND client_id=NEW.client_id
 AND external_day=NEW.external_day AND external_id=NEW.external_id)
BEGIN SELECT RAISE(ABORT,'external message already used'); END;
CREATE TRIGGER dana_notify_query_update_guard BEFORE UPDATE ON dana_sandbox_notify_queries
WHEN OLD.state!='claimed' OR NEW.state NOT IN ('review','matched_paid_candidate','matched_cancelled')
 OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.merchant_id IS NOT OLD.merchant_id OR NEW.client_id IS NOT OLD.client_id
 OR NEW.external_day IS NOT OLD.external_day OR NEW.external_id IS NOT OLD.external_id
 OR NEW.notice_status IS NOT OLD.notice_status OR NEW.provider_reference IS NOT OLD.provider_reference
 OR NEW.amount_idr IS NOT OLD.amount_idr OR NEW.claimed_at IS NOT OLD.claimed_at
 OR (NEW.state='matched_paid_candidate' AND OLD.notice_status!='00')
 OR (NEW.state='matched_cancelled' AND OLD.notice_status!='05')
BEGIN SELECT RAISE(ABORT,'sandbox query evidence immutable'); END;
CREATE TRIGGER dana_notify_query_no_delete BEFORE DELETE ON dana_sandbox_notify_queries
BEGIN SELECT RAISE(ABORT,'sandbox query retained'); END;
