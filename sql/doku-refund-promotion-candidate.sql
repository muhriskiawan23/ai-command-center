-- Subscription lifecycle candidate. Apply only after the preceding isolated-staging migrations.
-- Terms and purchases remain append-only. A Basic -> Pro upgrade supersedes Basic immediately;
-- renewal and downgrade terms begin exactly when the current term expires.
DROP TRIGGER doku_term_no_update;
CREATE TRIGGER doku_term_no_update BEFORE UPDATE ON doku_subscription_term
BEGIN SELECT RAISE(ABORT,'immutable term'); END;

CREATE TABLE doku_subscription_transition (
 old_invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES doku_subscription_term(invoice_id),
 new_invoice_id TEXT NOT NULL UNIQUE REFERENCES doku_verified_purchase(invoice_id),
 account_id TEXT NOT NULL,
 effective_at_ms INTEGER NOT NULL CHECK(effective_at_ms>=0),
 kind TEXT NOT NULL CHECK(kind='upgrade'),
 FOREIGN KEY(old_invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id)
) STRICT;
CREATE TRIGGER doku_transition_guard BEFORE INSERT ON doku_subscription_transition
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM doku_subscription_term old
  JOIN doku_verified_purchase oldp ON oldp.invoice_id=old.invoice_id AND oldp.account_id=old.account_id
  JOIN doku_verified_purchase newp ON newp.invoice_id=NEW.new_invoice_id AND newp.account_id=NEW.account_id
  WHERE old.invoice_id=NEW.old_invoice_id AND old.account_id=NEW.account_id
   AND oldp.sku='basic' AND newp.sku='pro'
   AND old.starts_at_ms<=NEW.effective_at_ms AND old.expires_at_ms>NEW.effective_at_ms
   AND newp.verified_at_ms=NEW.effective_at_ms
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=old.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=old.invoice_id)
 ) THEN RAISE(ABORT,'invalid immediate upgrade') END;
END;
CREATE TRIGGER doku_transition_no_update BEFORE UPDATE ON doku_subscription_transition
BEGIN SELECT RAISE(ABORT,'immutable transition'); END;
CREATE TRIGGER doku_transition_no_delete BEFORE DELETE ON doku_subscription_transition
BEGIN SELECT RAISE(ABORT,'immutable transition'); END;

CREATE TABLE doku_subscription_schedule (
 schedule_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 source_invoice_id TEXT NOT NULL,
 target_invoice_id TEXT,
 target_sku TEXT NOT NULL CHECK(target_sku IN ('free','basic','pro')),
 effective_at_ms INTEGER NOT NULL CHECK(effective_at_ms>=0),
 kind TEXT NOT NULL CHECK(kind IN ('renewal','downgrade','cancel')),
 status TEXT NOT NULL CHECK(status IN ('scheduled','cancelled','applied')),
 created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
 FOREIGN KEY(source_invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id),
 FOREIGN KEY(target_invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id),
 CHECK((kind='cancel' AND target_invoice_id IS NULL AND target_sku='free') OR
       (kind IN ('renewal','downgrade') AND target_invoice_id IS NOT NULL AND target_sku IN ('basic','pro')))
) STRICT;
CREATE UNIQUE INDEX doku_schedule_owner_active ON doku_subscription_schedule(account_id) WHERE status='scheduled';
CREATE TRIGGER doku_schedule_guard BEFORE INSERT ON doku_subscription_schedule
BEGIN
 SELECT CASE WHEN NEW.kind='cancel' AND NOT EXISTS(
  SELECT 1 FROM doku_subscription_term s
  WHERE s.invoice_id=NEW.source_invoice_id AND s.account_id=NEW.account_id
   AND s.expires_at_ms=NEW.effective_at_ms
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=s.invoice_id)
 ) THEN RAISE(ABORT,'invalid cancellation schedule') END;
 SELECT CASE WHEN NEW.kind IN ('renewal','downgrade') AND NOT EXISTS(
  SELECT 1 FROM doku_subscription_term s
  JOIN doku_verified_purchase sp ON sp.invoice_id=s.invoice_id AND sp.account_id=s.account_id
  JOIN doku_subscription_term t ON t.invoice_id=NEW.target_invoice_id AND t.account_id=NEW.account_id
  JOIN doku_verified_purchase tp ON tp.invoice_id=t.invoice_id AND tp.account_id=t.account_id
  WHERE s.invoice_id=NEW.source_invoice_id AND s.account_id=NEW.account_id
   AND s.expires_at_ms=NEW.effective_at_ms AND t.starts_at_ms=NEW.effective_at_ms
   AND tp.sku=NEW.target_sku
   AND ((NEW.kind='renewal' AND sp.sku=tp.sku) OR (NEW.kind='downgrade' AND sp.sku='pro' AND tp.sku='basic'))
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=s.invoice_id)
 ) THEN RAISE(ABORT,'invalid plan schedule') END;
END;
CREATE TRIGGER doku_schedule_update_guard BEFORE UPDATE ON doku_subscription_schedule
BEGIN
 SELECT CASE WHEN NOT (
  NEW.schedule_id=OLD.schedule_id AND NEW.account_id=OLD.account_id AND
  NEW.source_invoice_id=OLD.source_invoice_id AND NEW.target_invoice_id IS OLD.target_invoice_id AND
  NEW.target_sku=OLD.target_sku AND NEW.effective_at_ms=OLD.effective_at_ms AND
  NEW.kind=OLD.kind AND NEW.created_at_ms=OLD.created_at_ms AND
  OLD.status='scheduled' AND NEW.status IN ('cancelled','applied')
 ) THEN RAISE(ABORT,'immutable schedule') END;
END;
CREATE TRIGGER doku_schedule_no_delete BEFORE DELETE ON doku_subscription_schedule
BEGIN SELECT RAISE(ABORT,'immutable schedule'); END;

DROP TRIGGER doku_term_no_overlap;
CREATE TRIGGER doku_term_no_overlap BEFORE INSERT ON doku_subscription_term
BEGIN
 SELECT CASE WHEN EXISTS(
  SELECT 1 FROM doku_subscription_term t
  WHERE t.account_id=NEW.account_id AND t.starts_at_ms<NEW.expires_at_ms AND t.expires_at_ms>NEW.starts_at_ms
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=NEW.starts_at_ms)
 ) THEN RAISE(ABORT,'overlapping term') END;
END;

DROP TRIGGER doku_reservation_guard;
CREATE TRIGGER doku_reservation_guard BEFORE INSERT ON doku_credit_reservation
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_credit_usage WHERE operation_id=NEW.operation_id)
 OR NOT EXISTS(
  SELECT 1 FROM doku_subscription_term t JOIN doku_verified_purchase p USING(invoice_id,account_id)
  WHERE t.invoice_id=NEW.invoice_id AND t.account_id=NEW.account_id
   AND NEW.reserved_at_ms>=t.starts_at_ms AND NEW.reserved_at_ms<t.expires_at_ms
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=NEW.reserved_at_ms)
   AND NEW.credits<=p.credits
    -COALESCE((SELECT SUM(credits) FROM doku_credit_usage WHERE invoice_id=t.invoice_id),0)
    -COALESCE((SELECT SUM(r.credits) FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution z USING(operation_id) WHERE r.invoice_id=t.invoice_id AND z.operation_id IS NULL),0)
 ) THEN RAISE(ABORT,'reservation unavailable') END;
END;
DROP TRIGGER doku_usage_guard;
CREATE TRIGGER doku_usage_guard BEFORE INSERT ON doku_credit_usage
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM doku_credit_reservation r JOIN doku_credit_resolution x USING(operation_id)
  JOIN doku_subscription_term t ON t.invoice_id=r.invoice_id AND t.account_id=r.account_id
  WHERE r.operation_id=NEW.operation_id AND r.invoice_id=NEW.invoice_id
   AND r.account_id=NEW.account_id AND r.credits=NEW.credits
   AND x.outcome='settled' AND x.resolved_at_ms=NEW.used_at_ms
   AND NEW.used_at_ms>=t.starts_at_ms AND NEW.used_at_ms<t.expires_at_ms
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition z WHERE z.old_invoice_id=t.invoice_id AND z.effective_at_ms<=r.reserved_at_ms)
 ) THEN RAISE(ABORT,'verified active reservation required') END;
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
   AND t.starts_at_ms<=CAST(unixepoch('subsec')*1000 AS INTEGER)
   AND t.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER)
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=CAST(unixepoch('subsec')*1000 AS INTEGER))
 ),100000000) THEN RAISE(ABORT,'live library entitlement exceeded') END;
END;

-- A refunded future purchase must not remain scheduled or block later renewals.
CREATE TRIGGER doku_schedule_refund_cancel AFTER INSERT ON doku_revocation
BEGIN
 UPDATE doku_subscription_schedule SET status='cancelled'
 WHERE target_invoice_id=NEW.invoice_id AND status='scheduled';
END;
