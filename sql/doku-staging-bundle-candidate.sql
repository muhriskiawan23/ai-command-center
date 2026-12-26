-- Staging candidate only. Do not execute against production.

-- doku-commercial-candidate.sql
-- Candidate only: do not migrate into production before settlement and security gates.
PRAGMA foreign_keys=ON;
CREATE TABLE doku_verified_purchase (
 invoice_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL UNIQUE,
 catalog_version TEXT NOT NULL CHECK(catalog_version='doku-20261225-v1'),
 sku TEXT NOT NULL,
 amount_idr INTEGER NOT NULL,
 credits INTEGER NOT NULL,
 verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms>=0),
 CHECK((sku='basic' AND amount_idr=91771 AND credits=1000) OR
       (sku='pro' AND amount_idr=220508 AND credits=2500)),
 UNIQUE(invoice_id,account_id)
) STRICT;
CREATE TABLE doku_subscription_term (
 invoice_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 starts_at_ms INTEGER NOT NULL CHECK(starts_at_ms>=0),
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms-starts_at_ms=2592000000),
 FOREIGN KEY(invoice_id,account_id) REFERENCES doku_verified_purchase(invoice_id,account_id),
 UNIQUE(invoice_id,account_id)
) STRICT;
CREATE INDEX doku_term_owner ON doku_subscription_term(account_id,expires_at_ms);
CREATE TRIGGER doku_term_no_overlap BEFORE INSERT ON doku_subscription_term
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_subscription_term
 WHERE account_id=NEW.account_id AND starts_at_ms<NEW.expires_at_ms AND expires_at_ms>NEW.starts_at_ms)
 THEN RAISE(ABORT,'overlapping term') END;
END;
CREATE TABLE doku_credit_usage (
 operation_id TEXT PRIMARY KEY NOT NULL,
 invoice_id TEXT NOT NULL,
 account_id TEXT NOT NULL,
 credits INTEGER NOT NULL CHECK(credits>0),
 used_at_ms INTEGER NOT NULL,
 FOREIGN KEY(invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id)
) STRICT;
CREATE INDEX doku_usage_invoice ON doku_credit_usage(invoice_id);
CREATE TRIGGER doku_usage_guard BEFORE INSERT ON doku_credit_usage
BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM doku_subscription_term t JOIN doku_verified_purchase p USING(invoice_id,account_id)
 WHERE t.invoice_id=NEW.invoice_id AND t.account_id=NEW.account_id
 AND NEW.used_at_ms>=t.starts_at_ms AND NEW.used_at_ms<t.expires_at_ms
 AND NEW.credits<=p.credits-COALESCE((SELECT SUM(credits) FROM doku_credit_usage WHERE invoice_id=NEW.invoice_id),0)
 ) THEN RAISE(ABORT,'credit or term unavailable') END;
END;
-- Append-only candidate; refunds/reversals need a separate fence before launch.
CREATE TRIGGER doku_purchase_no_update BEFORE UPDATE ON doku_verified_purchase BEGIN SELECT RAISE(ABORT,'immutable purchase'); END;
CREATE TRIGGER doku_purchase_no_delete BEFORE DELETE ON doku_verified_purchase BEGIN SELECT RAISE(ABORT,'immutable purchase'); END;
CREATE TRIGGER doku_term_no_update BEFORE UPDATE ON doku_subscription_term BEGIN SELECT RAISE(ABORT,'immutable term'); END;
CREATE TRIGGER doku_term_no_delete BEFORE DELETE ON doku_subscription_term BEGIN SELECT RAISE(ABORT,'immutable term'); END;
CREATE TRIGGER doku_usage_no_update BEFORE UPDATE ON doku_credit_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;
CREATE TRIGGER doku_usage_no_delete BEFORE DELETE ON doku_credit_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;


-- doku-credit-reservation-candidate.sql
-- Apply only after doku-commercial-candidate.sql in isolated test storage.
-- All paid AI requests must use this reservation path before dispatch.
CREATE TABLE doku_credit_reservation (
 operation_id TEXT PRIMARY KEY NOT NULL,
 invoice_id TEXT NOT NULL,
 account_id TEXT NOT NULL,
 credits INTEGER NOT NULL CHECK(credits>0),
 reserved_at_ms INTEGER NOT NULL,
 FOREIGN KEY(invoice_id,account_id) REFERENCES doku_subscription_term(invoice_id,account_id)
) STRICT;
CREATE TABLE doku_credit_resolution (
 operation_id TEXT PRIMARY KEY NOT NULL REFERENCES doku_credit_reservation(operation_id),
 outcome TEXT NOT NULL CHECK(outcome IN ('settled','released')),
 resolved_at_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER doku_reservation_guard BEFORE INSERT ON doku_credit_reservation
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM doku_credit_usage WHERE operation_id=NEW.operation_id)
 OR NOT EXISTS(SELECT 1 FROM doku_subscription_term t JOIN doku_verified_purchase p USING(invoice_id,account_id)
 WHERE t.invoice_id=NEW.invoice_id AND t.account_id=NEW.account_id
 AND NEW.reserved_at_ms>=t.starts_at_ms AND NEW.reserved_at_ms<t.expires_at_ms
 AND NEW.credits<=p.credits
 -COALESCE((SELECT SUM(credits) FROM doku_credit_usage WHERE invoice_id=t.invoice_id),0)
 -COALESCE((SELECT SUM(r.credits) FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE r.invoice_id=t.invoice_id AND x.operation_id IS NULL),0))
 THEN RAISE(ABORT,'reservation unavailable') END;
END;
-- Replace direct debit guard with a reservation-only settlement fence.
DROP TRIGGER doku_usage_guard;
CREATE TRIGGER doku_usage_guard BEFORE INSERT ON doku_credit_usage
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM doku_credit_reservation r JOIN doku_credit_resolution x USING(operation_id)
 WHERE r.operation_id=NEW.operation_id AND r.invoice_id=NEW.invoice_id AND r.account_id=NEW.account_id
 AND r.credits=NEW.credits AND x.outcome='settled' AND x.resolved_at_ms=NEW.used_at_ms)
 THEN RAISE(ABORT,'verified reservation required') END;
END;
CREATE TRIGGER doku_resolution_guard BEFORE INSERT ON doku_credit_resolution
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM doku_credit_reservation r WHERE r.operation_id=NEW.operation_id AND NEW.resolved_at_ms>=r.reserved_at_ms)
 THEN RAISE(ABORT,'invalid resolution') END;
END;
CREATE TRIGGER doku_resolution_settle AFTER INSERT ON doku_credit_resolution WHEN NEW.outcome='settled'
BEGIN
 INSERT INTO doku_credit_usage(operation_id,invoice_id,account_id,credits,used_at_ms)
 SELECT operation_id,invoice_id,account_id,credits,NEW.resolved_at_ms FROM doku_credit_reservation WHERE operation_id=NEW.operation_id;
END;
CREATE TRIGGER doku_reservation_no_update BEFORE UPDATE ON doku_credit_reservation BEGIN SELECT RAISE(ABORT,'immutable reservation'); END;
CREATE TRIGGER doku_reservation_no_delete BEFORE DELETE ON doku_credit_reservation BEGIN SELECT RAISE(ABORT,'immutable reservation'); END;
CREATE TRIGGER doku_resolution_no_update BEFORE UPDATE ON doku_credit_resolution BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;
CREATE TRIGGER doku_resolution_no_delete BEFORE DELETE ON doku_credit_resolution BEGIN SELECT RAISE(ABORT,'immutable resolution'); END;


-- doku-library-candidate.sql
-- Candidate only. Never apply to production without review.
CREATE TABLE library_account_quota (
 account_id TEXT PRIMARY KEY,
 quota_bytes INTEGER NOT NULL CHECK(quota_bytes IN (100000000,2000000000,5000000000))
) STRICT;
CREATE TABLE library_object (
 file_id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES library_account_quota(account_id),
 object_key TEXT NOT NULL UNIQUE,
 display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 255),
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
 created_at_ms INTEGER NOT NULL CHECK(created_at_ms>=0),
 state TEXT NOT NULL CHECK(state IN ('reserved','ready','deleting')),
 UNIQUE(account_id,file_id)
) STRICT;
CREATE INDEX library_owner_state ON library_object(account_id,state,created_at_ms);
CREATE TRIGGER library_reserve_quota BEFORE INSERT ON library_object BEGIN
 SELECT CASE WHEN NEW.state!='reserved' OR NOT EXISTS(
 SELECT 1 FROM library_account_quota q WHERE q.account_id=NEW.account_id
 AND NEW.size_bytes<=q.quota_bytes-COALESCE((SELECT SUM(size_bytes) FROM library_object WHERE account_id=NEW.account_id),0)
 ) THEN RAISE(ABORT,'library quota exceeded or unavailable') END;
END;
CREATE TRIGGER library_object_identity BEFORE UPDATE ON library_object BEGIN
 SELECT CASE WHEN NEW.file_id!=OLD.file_id OR NEW.account_id!=OLD.account_id OR NEW.object_key!=OLD.object_key OR NEW.size_bytes!=OLD.size_bytes OR NEW.created_at_ms!=OLD.created_at_ms OR NEW.display_name!=OLD.display_name
 OR NOT ((OLD.state='reserved' AND NEW.state IN ('ready','deleting')) OR (OLD.state='ready' AND NEW.state='deleting'))
 THEN RAISE(ABORT,'invalid library transition') END;
END;
CREATE TRIGGER library_delete_guard BEFORE DELETE ON library_object WHEN OLD.state!='deleting' BEGIN
 SELECT RAISE(ABORT,'object deletion must be staged');
END;


-- doku-library-lock-candidate.sql
-- No automatic expiry: an ambiguous writer must be fenced before manual recovery.
CREATE TABLE library_operation_lock (
 lock_key TEXT PRIMARY KEY,
 holder TEXT NOT NULL UNIQUE,
 acquired_at_ms INTEGER NOT NULL CHECK(acquired_at_ms>=0)
) STRICT;
CREATE TRIGGER library_operation_lock_immutable BEFORE UPDATE ON library_operation_lock
BEGIN SELECT RAISE(ABORT,'lock immutable'); END;


-- doku-library-entitlement-fence-candidate.sql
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


-- doku-revocation-candidate.sql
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


-- doku-refund-promotion-candidate.sql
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

