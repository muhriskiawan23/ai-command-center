-- Apply after the commercial, reservation, Library and entitlement-fence candidates.
-- Purchases and terms stay immutable; a refund is an appended revocation.
CREATE TABLE doku_revocation (
 invoice_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('refund')),
 revoked_at_ms INTEGER NOT NULL CHECK(revoked_at_ms>=0),
 FOREIGN KEY(invoice_id,account_id) REFERENCES doku_verified_purchase(invoice_id,account_id)
) STRICT;
CREATE TRIGGER doku_revocation_no_update BEFORE UPDATE ON doku_revocation BEGIN SELECT RAISE(ABORT,'immutable revocation'); END;
CREATE TRIGGER doku_revocation_no_delete BEFORE DELETE ON doku_revocation BEGIN SELECT RAISE(ABORT,'immutable revocation'); END;
DROP TRIGGER doku_term_no_overlap;
CREATE TRIGGER doku_term_no_overlap BEFORE INSERT ON doku_subscription_term
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_subscription_term t
 WHERE t.account_id=NEW.account_id AND t.starts_at_ms<NEW.expires_at_ms AND t.expires_at_ms>NEW.starts_at_ms
 AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id))
 THEN RAISE(ABORT,'overlapping term') END;
END;
CREATE TRIGGER doku_reservation_revoked BEFORE INSERT ON doku_credit_reservation
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_revocation WHERE invoice_id=NEW.invoice_id)
 THEN RAISE(ABORT,'reservation unavailable') END;
END;
DROP TRIGGER library_live_entitlement_admission;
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
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
 ),100000000) THEN RAISE(ABORT,'live library entitlement exceeded') END;
END;
