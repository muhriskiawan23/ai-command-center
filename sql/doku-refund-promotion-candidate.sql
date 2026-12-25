-- Apply after doku-revocation-candidate.sql.
-- Refunding a Basic starts the already paid, still scheduled Pro immediately (full 30 days).
-- Terms stay immutable except for exactly that move.
DROP TRIGGER doku_term_no_update;
CREATE TRIGGER doku_term_no_update BEFORE UPDATE ON doku_subscription_term
BEGIN
 SELECT CASE WHEN NOT (NEW.invoice_id=OLD.invoice_id AND NEW.account_id=OLD.account_id AND NEW.starts_at_ms<OLD.starts_at_ms
  AND EXISTS(SELECT 1 FROM doku_verified_purchase p WHERE p.invoice_id=OLD.invoice_id AND p.sku='pro')
  AND NOT EXISTS(SELECT 1 FROM doku_revocation WHERE invoice_id=OLD.invoice_id)
  AND EXISTS(SELECT 1 FROM doku_revocation v JOIN doku_subscription_term b ON b.invoice_id=v.invoice_id
   JOIN doku_verified_purchase bp ON bp.invoice_id=b.invoice_id AND bp.sku='basic'
   WHERE v.account_id=OLD.account_id AND b.expires_at_ms=OLD.starts_at_ms AND v.revoked_at_ms=NEW.starts_at_ms))
 THEN RAISE(ABORT,'immutable term') END;
END;
CREATE TRIGGER doku_revocation_promotes_scheduled AFTER INSERT ON doku_revocation
BEGIN
 UPDATE doku_subscription_term SET starts_at_ms=NEW.revoked_at_ms, expires_at_ms=NEW.revoked_at_ms+2592000000
 WHERE account_id=NEW.account_id AND starts_at_ms>NEW.revoked_at_ms
  AND starts_at_ms=(SELECT expires_at_ms FROM doku_subscription_term WHERE invoice_id=NEW.invoice_id)
  AND invoice_id IN (SELECT invoice_id FROM doku_verified_purchase WHERE sku='pro')
  AND invoice_id NOT IN (SELECT invoice_id FROM doku_revocation)
  AND EXISTS(SELECT 1 FROM doku_verified_purchase WHERE invoice_id=NEW.invoice_id AND sku='basic');
END;
