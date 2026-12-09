-- DANA sandbox-only. Never apply to the production chat or billing database.
CREATE TABLE dana_sandbox_invoices (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, amount_idr INTEGER NOT NULL CHECK(amount_idr > 0),
 expires_at INTEGER NOT NULL CHECK(expires_at > 0), created_at INTEGER NOT NULL CHECK(created_at >= 0 AND created_at < expires_at)
);
CREATE TABLE dana_sandbox_attempts (
 id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES dana_sandbox_invoices(id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('hosted','qris')),
 external_day TEXT NOT NULL, external_id TEXT NOT NULL, channel_id TEXT NOT NULL,
 order_snapshot TEXT NOT NULL CHECK(json_valid(order_snapshot)),
 request_body TEXT NOT NULL CHECK(json_valid(request_body)),
 request_path TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','dispatched','uncertain','reference_bound')),
 provider_reference TEXT, updated_at INTEGER NOT NULL CHECK(updated_at >= created_at),
 UNIQUE(invoice_id,mode),
 UNIQUE(merchant_id,client_id,external_day,external_id),
 UNIQUE(merchant_id,provider_reference),
 CHECK((state='reference_bound' AND provider_reference IS NOT NULL) OR (state!='reference_bound' AND provider_reference IS NULL))
);
CREATE TRIGGER dana_invoice_immutable BEFORE UPDATE ON dana_sandbox_invoices
BEGIN SELECT RAISE(ABORT,'sandbox invoice immutable'); END;
CREATE TRIGGER dana_attempt_immutable BEFORE UPDATE ON dana_sandbox_attempts
WHEN NEW.id IS NOT OLD.id OR NEW.invoice_id IS NOT OLD.invoice_id OR NEW.merchant_id IS NOT OLD.merchant_id
 OR NEW.client_id IS NOT OLD.client_id OR NEW.mode IS NOT OLD.mode OR NEW.external_day IS NOT OLD.external_day
 OR NEW.external_id IS NOT OLD.external_id OR NEW.channel_id IS NOT OLD.channel_id OR NEW.order_snapshot IS NOT OLD.order_snapshot
 OR NEW.request_body IS NOT OLD.request_body OR NEW.request_path IS NOT OLD.request_path
 OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at
 OR NEW.updated_at < OLD.updated_at
BEGIN SELECT RAISE(ABORT,'sandbox attempt immutable'); END;
CREATE TRIGGER dana_attempt_transition BEFORE UPDATE ON dana_sandbox_attempts
WHEN NOT ((OLD.state='prepared' AND NEW.state='dispatched') OR
 (OLD.state='dispatched' AND NEW.state IN ('uncertain','reference_bound')))
BEGIN SELECT RAISE(ABORT,'invalid sandbox attempt transition'); END;
CREATE TRIGGER dana_attempt_no_delete BEFORE DELETE ON dana_sandbox_attempts
BEGIN SELECT RAISE(ABORT,'sandbox attempt retained for reconciliation'); END;
CREATE TRIGGER dana_invoice_no_delete BEFORE DELETE ON dana_sandbox_invoices
BEGIN SELECT RAISE(ABORT,'sandbox invoice retained for reconciliation'); END;
