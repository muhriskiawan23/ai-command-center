-- Apply only to an isolated candidate database containing both commercial and Library schemas.
-- Existing objects survive expiry and downgrade. Every new reservation checks current entitlement.
CREATE TRIGGER library_live_entitlement_admission
BEFORE INSERT ON library_object
BEGIN
 SELECT CASE WHEN NEW.size_bytes + COALESCE(
  (SELECT SUM(size_bytes) FROM library_object WHERE account_id=NEW.account_id),0
 ) > COALESCE((
  SELECT CASE p.sku WHEN 'basic' THEN 2000000000 WHEN 'pro' THEN 5000000000 ELSE 100000000 END
  FROM doku_subscription_term t
  JOIN doku_verified_purchase p ON p.invoice_id=t.invoice_id AND p.account_id=t.account_id
  WHERE t.account_id=NEW.account_id
   AND t.starts_at_ms <= CAST(unixepoch('subsec')*1000 AS INTEGER)
   AND t.expires_at_ms > CAST(unixepoch('subsec')*1000 AS INTEGER)
 ),100000000) THEN RAISE(ABORT,'live library entitlement exceeded') END;
END;
