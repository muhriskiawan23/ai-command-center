-- One-time STAGING-only recovery for the confirmed 2026-12-26 redirect:error compatibility incident.
-- Back up and verify the dedicated staging database before applying. Never execute on production.
-- Only the single pending, ungranted invoice created in the confirmed broken deployment window may be released.
-- Keep the row for later reconciliation; no deletion and no subscription/credit mutation.
UPDATE doku_sandbox_orders SET status='expired'
 WHERE status='pending' AND created_at_ms>=1798245105000 AND created_at_ms<1798246740000
 AND NOT EXISTS(SELECT 1 FROM doku_verified_purchase p WHERE p.invoice_id=doku_sandbox_orders.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM doku_sandbox_grants g WHERE g.invoice_id=doku_sandbox_orders.invoice_id)
 AND (SELECT count(*) FROM doku_sandbox_orders WHERE status='pending' AND created_at_ms>=1798245105000 AND created_at_ms<1798246740000
 AND NOT EXISTS(SELECT 1 FROM doku_verified_purchase p WHERE p.invoice_id=doku_sandbox_orders.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM doku_sandbox_grants g WHERE g.invoice_id=doku_sandbox_orders.invoice_id))=1;
