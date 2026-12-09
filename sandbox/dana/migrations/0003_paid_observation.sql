-- Isolated DANA SANDBOX migration candidate. Do not apply remotely without approval.
-- Historical observations intentionally retain NULL and cannot become handoff candidates.
ALTER TABLE dana_sandbox_notify_queries ADD COLUMN paid_at_ms INTEGER;
CREATE TRIGGER dana_paid_observation_insert_guard BEFORE INSERT ON dana_sandbox_notify_queries
WHEN NEW.paid_at_ms IS NOT NULL
BEGIN SELECT RAISE(ABORT,'initial claim cannot contain payment time'); END;
CREATE TRIGGER dana_paid_observation_update_guard BEFORE UPDATE ON dana_sandbox_notify_queries
WHEN (NEW.state='matched_paid_candidate' AND
 (typeof(NEW.paid_at_ms)!='integer' OR NOT EXISTS(
 SELECT 1 FROM dana_sandbox_attempts a JOIN dana_sandbox_invoices i ON i.id=a.invoice_id
 WHERE a.id=NEW.attempt_id AND NEW.paid_at_ms>=a.created_at AND NEW.paid_at_ms>=i.created_at
 AND NEW.paid_at_ms<a.expires_at AND NEW.paid_at_ms<i.expires_at
 AND NEW.paid_at_ms<=NEW.claimed_at)))
 OR (NEW.state!='matched_paid_candidate' AND NEW.paid_at_ms IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'payment time unavailable or outside invoice window'); END;
