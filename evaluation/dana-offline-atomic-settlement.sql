-- OFFLINE ONLY: one SQLite transaction boundary for the existing sandbox journal.
-- No remote migration, provider authentication, commercial entitlement or production receipt.
-- The source observation is already matched by the sandbox reconciler; it is not proof of real funds.
CREATE TABLE dana_offline_settlement_candidate (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_sandbox_invoices(id),
 owner_id TEXT NOT NULL,
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),
 catalog_version TEXT NOT NULL CHECK(catalog_version='official-20261209-v1'),
 attempt_id TEXT NOT NULL UNIQUE REFERENCES dana_sandbox_attempts(id),
 merchant_id TEXT NOT NULL,
 client_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL,
 amount_idr INTEGER NOT NULL,
 issued_ms INTEGER NOT NULL CHECK(issued_ms>=1796817257245),
 expires_ms INTEGER NOT NULL CHECK(expires_ms>issued_ms AND expires_ms-issued_ms<=900000),
 paid_ms INTEGER NOT NULL CHECK(paid_ms>=issued_ms AND paid_ms<expires_ms),
 completed_ms INTEGER NOT NULL CHECK(completed_ms>=paid_ms),
 committed_ms INTEGER NOT NULL CHECK(committed_ms>=completed_ms AND committed_ms<=253399708799999),
 UNIQUE(merchant_id,provider_reference),
 CHECK((sku='basic' AND amount_idr=73381) OR (sku='pro' AND amount_idr=183727))
) STRICT;

-- Derived immutable service schedule, separate from provider payment timestamps.
CREATE TABLE dana_offline_service_schedule (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_offline_settlement_candidate(invoice_id),
 owner_id TEXT NOT NULL,
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),
 starts_ms INTEGER NOT NULL CHECK(starts_ms BETWEEN 0 AND 253399708799999),
 ends_ms INTEGER NOT NULL CHECK(ends_ms=starts_ms+2592000000)
) STRICT;
CREATE INDEX dana_offline_schedule_owner ON dana_offline_service_schedule(owner_id,ends_ms);
CREATE TRIGGER dana_offline_schedule_guard BEFORE INSERT ON dana_offline_service_schedule
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_offline_service_schedule WHERE invoice_id=NEW.invoice_id)
 OR NOT EXISTS(SELECT 1 FROM dana_offline_settlement_candidate s WHERE s.invoice_id=NEW.invoice_id
 AND s.owner_id=NEW.owner_id AND s.sku=NEW.sku
 AND NEW.starts_ms=MAX(s.paid_ms,COALESCE((SELECT MAX(p.ends_ms) FROM dana_offline_service_schedule p WHERE p.owner_id=s.owner_id),0)))
 THEN RAISE(ABORT,'invalid immutable service schedule') END;
END;
CREATE TRIGGER dana_offline_schedule_no_update BEFORE UPDATE ON dana_offline_service_schedule
BEGIN SELECT RAISE(ABORT,'service schedule immutable'); END;
CREATE TRIGGER dana_offline_schedule_no_delete BEFORE DELETE ON dana_offline_service_schedule
BEGIN SELECT RAISE(ABORT,'service schedule retained'); END;

CREATE TRIGGER dana_offline_settlement_guard BEFORE INSERT ON dana_offline_settlement_candidate
BEGIN
 SELECT CASE WHEN NOT EXISTS (
 SELECT 1 FROM dana_sandbox_invoices i JOIN dana_sandbox_attempts a ON a.invoice_id=i.id
 JOIN dana_sandbox_notify_queries q ON q.attempt_id=a.id
 WHERE i.id=NEW.invoice_id AND i.owner_id=NEW.owner_id
 AND i.amount_idr=NEW.amount_idr AND i.created_at=NEW.issued_ms AND i.expires_at=NEW.expires_ms
 AND a.id=NEW.attempt_id AND a.state='reference_bound' AND a.merchant_id=NEW.merchant_id
 AND a.client_id=NEW.client_id AND a.provider_reference=NEW.provider_reference
 AND a.expires_at=i.expires_at AND NEW.paid_ms>=a.created_at
 AND q.merchant_id=a.merchant_id AND q.client_id=a.client_id AND q.provider_reference=a.provider_reference
 AND q.notice_status='00' AND q.state='matched_paid_candidate'
 AND q.amount_idr=NEW.amount_idr AND q.paid_at_ms=NEW.paid_ms
 AND q.completed_at=NEW.completed_ms AND q.claimed_at>=a.updated_at
 AND q.paid_at_ms<=q.claimed_at AND q.completed_at>=q.claimed_at
 AND NOT EXISTS(SELECT 1 FROM dana_sandbox_attempts b WHERE b.invoice_id=i.id AND b.id<>a.id AND b.state<>'prepared')
 AND NOT EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=i.id)
 ) THEN RAISE(ABORT,'sandbox settlement evidence mismatch or refund hold') END;
 -- Exact replay returns no changes and preserves the first commit timestamp.
 SELECT CASE WHEN EXISTS (
 SELECT 1 FROM dana_offline_settlement_candidate s WHERE s.invoice_id=NEW.invoice_id
 AND s.owner_id=NEW.owner_id AND s.sku=NEW.sku AND s.catalog_version=NEW.catalog_version
 AND s.attempt_id=NEW.attempt_id AND s.merchant_id=NEW.merchant_id AND s.client_id=NEW.client_id
 AND s.provider_reference=NEW.provider_reference AND s.amount_idr=NEW.amount_idr
 AND s.issued_ms=NEW.issued_ms AND s.expires_ms=NEW.expires_ms AND s.paid_ms=NEW.paid_ms
 AND s.completed_ms=NEW.completed_ms AND NEW.committed_ms>=s.committed_ms
 ) THEN RAISE(IGNORE) END;
 -- Reject identity conflicts, backdated evidence, mixed active plans or a refund-held remaining period.
 SELECT CASE WHEN EXISTS (
 SELECT 1 FROM dana_offline_settlement_candidate s
 WHERE s.invoice_id=NEW.invoice_id OR s.attempt_id=NEW.attempt_id
 OR (s.merchant_id=NEW.merchant_id AND s.provider_reference=NEW.provider_reference)
 OR (s.owner_id=NEW.owner_id AND s.paid_ms>NEW.paid_ms)
 ) THEN RAISE(ABORT,'sandbox settlement conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_offline_service_schedule p
 WHERE p.owner_id=NEW.owner_id AND p.ends_ms>NEW.paid_ms
 AND (p.sku<>NEW.sku OR EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=p.invoice_id)))
 THEN RAISE(ABORT,'phase one schedule requires review') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_offline_settlement_candidate s
 WHERE s.owner_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_offline_service_schedule p WHERE p.invoice_id=s.invoice_id))
 THEN RAISE(ABORT,'missing prior schedule') END;
END;
CREATE TRIGGER dana_offline_schedule_apply AFTER INSERT ON dana_offline_settlement_candidate
BEGIN
 INSERT INTO dana_offline_service_schedule(invoice_id,owner_id,sku,starts_ms,ends_ms)
 SELECT NEW.invoice_id,NEW.owner_id,NEW.sku,MAX(NEW.paid_ms,COALESCE(MAX(p.ends_ms),0)),MAX(NEW.paid_ms,COALESCE(MAX(p.ends_ms),0))+2592000000
 FROM dana_offline_service_schedule p WHERE p.owner_id=NEW.owner_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_offline_service_schedule p WHERE p.invoice_id=NEW.invoice_id AND p.owner_id=NEW.owner_id AND p.sku=NEW.sku)
 THEN RAISE(ABORT,'service schedule write suppressed') END;
END;
CREATE TRIGGER dana_offline_settlement_no_update BEFORE UPDATE ON dana_offline_settlement_candidate
BEGIN SELECT RAISE(ABORT,'sandbox settlement immutable'); END;
CREATE TRIGGER dana_offline_settlement_no_delete BEFORE DELETE ON dana_offline_settlement_candidate
BEGIN SELECT RAISE(ABORT,'sandbox settlement retained'); END;

-- Both projections derive from the immutable evidence row and its atomic schedule.
-- A later refund claim holds the projection immediately, but never erases its audit history.
-- This view MUST NOT be consumed as authorization to spend, an invoice or a financial ledger.
CREATE VIEW dana_offline_settlement_projection AS
 SELECT s.*, 'sandbox:'||s.invoice_id AS simulated_receipt_id,
 CASE s.sku WHEN 'basic' THEN 3990000 ELSE 9990000 END AS list_price_micro_usd,
 CASE s.sku WHEN 'basic' THEN 500000 ELSE 2000000 END AS simulated_grant_units,
 p.starts_ms AS simulated_start_ms, p.ends_ms AS simulated_end_ms,
 CASE WHEN EXISTS(SELECT 1 FROM dana_sandbox_refund_claims r WHERE r.invoice_id=s.invoice_id)
 THEN 'refund_hold' ELSE 'review_required' END AS disposition,
 0 AS commercial_entitlement
 FROM dana_offline_settlement_candidate s JOIN dana_offline_service_schedule p ON p.invoice_id=s.invoice_id;

-- Evaluation-only source fences: REPLACE can bypass delete triggers when recursive_triggers is OFF.
-- Reject all conflicting inserts before SQLite applies any conflict resolution strategy.
CREATE TRIGGER dana_eval_invoice_insert_fence BEFORE INSERT ON dana_sandbox_invoices
WHEN NEW.id IS NULL OR EXISTS(SELECT 1 FROM dana_sandbox_invoices i WHERE i.id=NEW.id)
BEGIN SELECT RAISE(ABORT,'sandbox invoice insert conflict'); END;
CREATE TRIGGER dana_eval_attempt_insert_fence BEFORE INSERT ON dana_sandbox_attempts
WHEN NEW.id IS NULL OR NEW.state<>'prepared' OR EXISTS(
 SELECT 1 FROM dana_sandbox_attempts a WHERE a.id=NEW.id
 OR (a.invoice_id=NEW.invoice_id AND a.mode=NEW.mode)
 OR (a.merchant_id=NEW.merchant_id AND a.client_id=NEW.client_id AND a.external_day=NEW.external_day AND a.external_id=NEW.external_id)
 OR (a.merchant_id=NEW.merchant_id AND a.provider_reference=NEW.provider_reference)
)
BEGIN SELECT RAISE(ABORT,'sandbox attempt insert conflict'); END;
CREATE TRIGGER dana_eval_query_insert_fence BEFORE INSERT ON dana_sandbox_notify_queries
WHEN NEW.attempt_id IS NULL OR EXISTS(
 SELECT 1 FROM dana_sandbox_notify_queries q WHERE q.attempt_id=NEW.attempt_id
 OR (q.merchant_id=NEW.merchant_id AND q.client_id=NEW.client_id AND q.external_day=NEW.external_day AND q.external_id=NEW.external_id)
)
BEGIN SELECT RAISE(ABORT,'sandbox query insert conflict'); END;
