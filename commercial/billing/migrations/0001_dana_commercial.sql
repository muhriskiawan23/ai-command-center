-- BOR AI commercial billing migration candidate v1. Fresh dedicated D1 ONLY.
-- Do not apply to production, QA, pilot, application DB or any existing billing
-- DB without explicit release approval, reviewed migration manifest and backup.
-- The validated relational invariants are retained from the isolated schema
-- family; the commercial identity and signed-evidence fence below are additional.
-- No data transfer from review/pilot/fixture DBs. No activation from SQL alone.
CREATE TABLE bor_commercial_install_guard (ok INTEGER NOT NULL CHECK(ok=1)) STRICT;
INSERT INTO bor_commercial_install_guard SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM sqlite_schema WHERE type IN ('table','view') AND name NOT IN ('bor_commercial_install_guard','d1_migrations','_cf_KV','sqlite_sequence') AND name NOT LIKE 'sqlite_%'
 ) THEN 1 ELSE 0 END;
DROP TABLE bor_commercial_install_guard;
CREATE TABLE bor_commercial_identity (
 id INTEGER PRIMARY KEY CHECK(id=1),
 service TEXT NOT NULL CHECK(service='bor-dana-commercial-v1'),
 schema_version INTEGER NOT NULL CHECK(schema_version=1)
) STRICT;
INSERT INTO bor_commercial_identity VALUES(1,'bor-dana-commercial-v1',1);
CREATE TRIGGER bor_commercial_identity_no_update BEFORE UPDATE ON bor_commercial_identity BEGIN SELECT RAISE(ABORT,'immutable commercial identity'); END;
CREATE TRIGGER bor_commercial_identity_no_delete BEFORE DELETE ON bor_commercial_identity BEGIN SELECT RAISE(ABORT,'immutable commercial identity'); END;
CREATE TRIGGER bor_commercial_identity_no_replace BEFORE INSERT ON bor_commercial_identity WHEN EXISTS(SELECT 1 FROM bor_commercial_identity) BEGIN SELECT RAISE(ABORT,'immutable commercial identity'); END;

-- Validated invariant source: evaluation/dana-production-review-inbox.sql blob bbbeacff1e2347539a6d9a2ced12219d7111a5b4
CREATE TABLE dana_production_review_claim (
 merchant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 invoice_id TEXT NOT NULL UNIQUE, amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 PRIMARY KEY(merchant_id,attempt_id), UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TABLE dana_production_review_candidate (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id),
 merchant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 CHECK(json_extract(evidence_json,'$.commercialEntitlement') IS 0),
 CHECK(json_extract(evidence_json,'$.authorization') IS 'not_granted'),
 CHECK(json_extract(evidence_json,'$.invoiceId') IS invoice_id),
 CHECK(json_extract(evidence_json,'$.merchantId') IS merchant_id),
 CHECK(json_extract(evidence_json,'$.attemptId') IS attempt_id),
 CHECK(json_extract(evidence_json,'$.providerReference') IS provider_reference)
) STRICT;
CREATE TRIGGER dana_review_candidate_guard BEFORE INSERT ON dana_production_review_candidate
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=NEW.invoice_id AND c.merchant_id=NEW.merchant_id AND c.attempt_id=NEW.attempt_id AND c.provider_reference=NEW.provider_reference AND c.amount_idr=json_extract(NEW.evidence_json,'$.amountIdr')) THEN RAISE(ABORT,'claim mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_production_review_candidate c WHERE c.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'candidate already exists') END;
END;
CREATE TRIGGER dana_review_claim_insert_guard BEFORE INSERT ON dana_production_review_claim
WHEN EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=NEW.invoice_id OR (c.merchant_id=NEW.merchant_id AND (c.attempt_id=NEW.attempt_id OR c.provider_reference=NEW.provider_reference)))
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER dana_review_claim_no_update BEFORE UPDATE ON dana_production_review_claim BEGIN SELECT RAISE(ABORT,'immutable claim'); END;
CREATE TRIGGER dana_review_claim_no_delete BEFORE DELETE ON dana_production_review_claim BEGIN SELECT RAISE(ABORT,'immutable claim'); END;
CREATE TRIGGER dana_review_candidate_no_update BEFORE UPDATE ON dana_production_review_candidate BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;
CREATE TRIGGER dana_review_candidate_no_delete BEFORE DELETE ON dana_production_review_candidate BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;

CREATE TABLE dana_review_recovery (invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id),attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 6),lease_until_ms INTEGER NOT NULL,next_ms INTEGER NOT NULL CHECK(next_ms>=lease_until_ms),token TEXT NOT NULL) STRICT;


-- Validated invariant source: evaluation/dana-production-settlement.sql blob 93940f90e47bc679890927aedcbc11f456c0d581
CREATE TABLE dana_review_settlement (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_candidate(invoice_id),
 merchant_id TEXT NOT NULL, provider_reference TEXT NOT NULL, owner_id TEXT NOT NULL, sku TEXT NOT NULL,
 UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TABLE dana_review_grant (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_settlement(invoice_id),
 owner_id TEXT NOT NULL, grant_units INTEGER NOT NULL CHECK(grant_units>0),
 starts_ms INTEGER NOT NULL, ends_ms INTEGER NOT NULL CHECK(ends_ms>starts_ms), settled_ms INTEGER NOT NULL CHECK(settled_ms>=0 AND starts_ms>=settled_ms)
) STRICT;
CREATE TABLE dana_review_hold (invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_claim(invoice_id), reason TEXT NOT NULL CHECK(reason IN ('refund','dispute'))) STRICT;
CREATE TRIGGER dana_hold_no_update BEFORE UPDATE ON dana_review_hold BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_hold_no_delete BEFORE DELETE ON dana_review_hold BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_hold_no_replace BEFORE INSERT ON dana_review_hold WHEN EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER dana_settlement_guard BEFORE INSERT ON dana_review_settlement
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id OR (s.merchant_id=NEW.merchant_id AND s.provider_reference=NEW.provider_reference)) THEN RAISE(ABORT,'already settled') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_production_review_candidate c WHERE c.invoice_id=NEW.invoice_id AND c.merchant_id=NEW.merchant_id AND c.provider_reference=NEW.provider_reference AND json_extract(c.evidence_json,'$.ownerId') IS NEW.owner_id AND json_extract(c.evidence_json,'$.sku') IS NEW.sku) THEN RAISE(ABORT,'evidence mismatch') END;
END;
CREATE TRIGGER dana_grant_guard BEFORE INSERT ON dana_review_grant
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'refund hold') END;
 -- Downgrade is queued behind every paid period; active Basic to Pro requires a separate prorated contract.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.settled_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM bor_commercial_subscription_terms o JOIN dana_review_settlement n ON n.invoice_id=NEW.invoice_id WHERE o.user_id=NEW.owner_id AND o.ends_ms>NEW.settled_ms AND o.sku='basic' AND n.sku='pro')
  AND NOT EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'cross plan') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'already granted') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id AND s.owner_id=NEW.owner_id AND NEW.grant_units=CASE s.sku WHEN 'basic' THEN 500000 WHEN 'pro' THEN 2000000 WHEN 'topup' THEN 500000 END) THEN RAISE(ABORT,'grant mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id AND s.sku='topup')
  AND (NEW.starts_ms<>NEW.settled_ms OR NEW.ends_ms-NEW.starts_ms<>31536000000) THEN RAISE(ABORT,'bad topup period') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_settlement s WHERE s.invoice_id=NEW.invoice_id AND s.sku IN ('basic','pro'))
  AND (NEW.ends_ms-NEW.starts_ms<>2592000000 OR NEW.starts_ms<>max(NEW.settled_ms,COALESCE((SELECT max(t.ends_ms) FROM bor_commercial_subscription_terms t WHERE t.user_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders o JOIN dana_commercial_upgrade_offers q ON q.offer_id=o.offer_id WHERE o.invoice_id=NEW.invoice_id AND q.source_term=t.order_id)),0))) THEN RAISE(ABORT,'bad period') END;
END;
CREATE TRIGGER dana_settlement_no_update BEFORE UPDATE ON dana_review_settlement BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER dana_settlement_no_delete BEFORE DELETE ON dana_review_settlement BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER dana_grant_no_update BEFORE UPDATE ON dana_review_grant BEGIN SELECT RAISE(ABORT,'immutable grant'); END;
CREATE TRIGGER dana_grant_no_delete BEFORE DELETE ON dana_review_grant BEGIN SELECT RAISE(ABORT,'immutable grant'); END;


-- Validated invariant source: evaluation/dana-production-invoice.sql blob 59e91ae78f3530111f2374b72e066bc506420423
CREATE TABLE dana_review_invoice (
 invoice_id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, sku TEXT NOT NULL CHECK(sku IN ('basic','pro','topup')),
 attempt_id TEXT NOT NULL UNIQUE, merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('hosted','qris')), catalog_version TEXT NOT NULL,
 price_micro_usd INTEGER NOT NULL, amount_idr INTEGER NOT NULL, grant_units INTEGER NOT NULL, fx TEXT NOT NULL CHECK(fx='18391'),
 issued_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL CHECK(expires_ms-issued_ms=900000),
 provider_reference TEXT, store_id TEXT, CHECK((mode='hosted' AND store_id IS NULL) OR (mode='qris' AND store_id IS NOT NULL AND length(store_id) BETWEEN 1 AND 64 AND length(attempt_id)<=25)), UNIQUE(merchant_id,provider_reference),
 CHECK((catalog_version='official-20261209-v1' AND sku='basic' AND price_micro_usd=3990000 AND amount_idr=73381 AND grant_units=500000)
  OR (catalog_version='official-20261209-v1' AND sku='pro' AND price_micro_usd=9990000 AND amount_idr=183727 AND grant_units=2000000)
  OR (catalog_version='topup-500-20261212-candidate' AND sku='topup' AND price_micro_usd=4490000 AND amount_idr=82576 AND grant_units=500000)
  OR (catalog_version='upgrade-pro-20261212-v1' AND sku='pro' AND price_micro_usd BETWEEN 6000000 AND 9990000 AND amount_idr BETWEEN 110346 AND 183727 AND grant_units=2000000))
) STRICT;
CREATE TRIGGER dana_invoice_insert_guard BEFORE INSERT ON dana_review_invoice BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id OR attempt_id=NEW.attempt_id) THEN RAISE(ABORT,'duplicate invoice') END;
 SELECT CASE WHEN NEW.provider_reference IS NOT NULL THEN RAISE(ABORT,'bind after create') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.owner_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id)) THEN RAISE(ABORT,'unresolved order') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms AND s.sku='basic' AND NEW.sku='pro') THEN RAISE(ABORT,'cross plan') END;
END;
CREATE TRIGGER dana_invoice_no_delete BEFORE DELETE ON dana_review_invoice BEGIN SELECT RAISE(ABORT,'immutable invoice'); END;
CREATE TRIGGER dana_invoice_bind_guard BEFORE UPDATE ON dana_review_invoice WHEN OLD.provider_reference IS NOT NULL OR NEW.provider_reference IS NULL OR NEW.invoice_id IS NOT OLD.invoice_id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.sku IS NOT OLD.sku OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.merchant_id IS NOT OLD.merchant_id OR NEW.client_id IS NOT OLD.client_id OR NEW.mode IS NOT OLD.mode OR NEW.store_id IS NOT OLD.store_id OR NEW.catalog_version IS NOT OLD.catalog_version OR NEW.price_micro_usd IS NOT OLD.price_micro_usd OR NEW.amount_idr IS NOT OLD.amount_idr OR NEW.grant_units IS NOT OLD.grant_units OR NEW.fx IS NOT OLD.fx OR NEW.issued_ms IS NOT OLD.issued_ms OR NEW.expires_ms IS NOT OLD.expires_ms BEGIN SELECT RAISE(ABORT,'immutable invoice'); END;


-- Validated invariant source: evaluation/dana-review-commercial-ledger.sql blob abb2af189efe3837169e1443ca766b788b778521
CREATE TRIGGER dana_ledger_invoice_fence BEFORE INSERT ON dana_review_settlement BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_production_review_candidate c ON c.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.invoice_id=NEW.invoice_id AND i.owner_id=NEW.owner_id AND i.sku=NEW.sku AND i.merchant_id=NEW.merchant_id AND i.provider_reference=NEW.provider_reference AND k.merchant_id=i.merchant_id AND k.attempt_id=i.attempt_id AND k.provider_reference=i.provider_reference AND k.amount_idr=i.amount_idr AND c.attempt_id=i.attempt_id AND c.merchant_id=i.merchant_id AND c.provider_reference=i.provider_reference AND json_extract(c.evidence_json,'$.clientId') IS i.client_id AND json_extract(c.evidence_json,'$.mode') IS i.mode AND json_extract(c.evidence_json,'$.catalogVersion') IS i.catalog_version AND json_extract(c.evidence_json,'$.issuedMs') IS i.issued_ms AND json_extract(c.evidence_json,'$.expiresMs') IS i.expires_ms AND json_type(c.evidence_json,'$.paidAtMs')='integer' AND json_extract(c.evidence_json,'$.paidAtMs')>=i.issued_ms AND json_extract(c.evidence_json,'$.paidAtMs')<i.expires_ms) THEN RAISE(ABORT,'invoice evidence mismatch') END;
END;
CREATE TRIGGER dana_ledger_grant_clock BEFORE INSERT ON dana_review_grant BEGIN
 SELECT CASE WHEN NEW.settled_ms<(SELECT json_extract(evidence_json,'$.paidAtMs') FROM dana_production_review_candidate WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'settlement before payment') END;
END;
CREATE TABLE dana_review_usage (
 request_id TEXT PRIMARY KEY NOT NULL,
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0),
 used_ms INTEGER NOT NULL CHECK(used_ms>=0)
) STRICT;
CREATE TRIGGER dana_usage_guard BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id) THEN RAISE(ABORT,'duplicate usage') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=NEW.invoice_id AND g.owner_id=NEW.owner_id AND NEW.used_ms>=g.starts_ms AND NEW.used_ms<g.ends_ms AND NOT EXISTS(SELECT 1 FROM dana_review_hold h JOIN dana_review_grant held ON held.invoice_id=h.invoice_id WHERE held.owner_id=NEW.owner_id AND held.ends_ms>NEW.used_ms) AND NEW.units<=g.grant_units-COALESCE((SELECT sum(u.units) FROM dana_review_usage u WHERE u.invoice_id=g.invoice_id),0)) THEN RAISE(ABORT,'usage not eligible') END;
END;
CREATE TRIGGER dana_usage_no_update BEFORE UPDATE ON dana_review_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;
CREATE TRIGGER dana_usage_no_delete BEFORE DELETE ON dana_review_usage BEGIN SELECT RAISE(ABORT,'immutable usage'); END;
CREATE VIEW dana_review_credit_ledger AS
 SELECT invoice_id,owner_id,grant_units AS delta_units,settled_ms AS event_ms,'grant' AS kind,invoice_id AS event_id FROM dana_review_grant
 UNION ALL SELECT invoice_id,owner_id,-units,used_ms,'usage',request_id FROM dana_review_usage;


-- Validated invariant source: evaluation/dana-ledger-reversal-fence.sql blob 920faf633d59291790a1d137ac5ee5b0b919de8d
CREATE TABLE dana_ledger_receipt (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL, merchant_id TEXT NOT NULL, provider_reference TEXT NOT NULL,
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro','topup')), amount_idr INTEGER NOT NULL CHECK(amount_idr>0),
 grant_units INTEGER NOT NULL CHECK(grant_units>0), settled_ms INTEGER NOT NULL,
 UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TRIGGER dana_ledger_receipt_guard BEFORE INSERT ON dana_ledger_receipt BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_ledger_receipt WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND provider_reference=NEW.provider_reference)) OR NOT EXISTS(
 SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id JOIN dana_review_invoice i ON i.invoice_id=g.invoice_id
 WHERE g.invoice_id=NEW.invoice_id AND g.owner_id=NEW.owner_id AND s.owner_id=g.owner_id AND i.owner_id=g.owner_id AND s.merchant_id=NEW.merchant_id AND s.provider_reference=NEW.provider_reference AND s.sku=NEW.sku AND i.sku=s.sku AND i.amount_idr=NEW.amount_idr AND i.grant_units=NEW.grant_units AND g.grant_units=NEW.grant_units AND g.settled_ms=NEW.settled_ms
 ) THEN RAISE(ABORT,'receipt mismatch') END;
END;
CREATE TRIGGER dana_ledger_receipt_apply AFTER INSERT ON dana_review_grant BEGIN
 INSERT INTO dana_ledger_receipt SELECT NEW.invoice_id,NEW.owner_id,s.merchant_id,s.provider_reference,s.sku,i.amount_idr,NEW.grant_units,NEW.settled_ms FROM dana_review_settlement s JOIN dana_review_invoice i ON i.invoice_id=s.invoice_id WHERE s.invoice_id=NEW.invoice_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_ledger_receipt WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'missing receipt') END;
END;
CREATE TRIGGER dana_ledger_receipt_no_update BEFORE UPDATE ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TRIGGER dana_ledger_receipt_no_delete BEFORE DELETE ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TABLE dana_ledger_reversal (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_ledger_receipt(invoice_id),
 event_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('refund','chargeback')),
 amount_idr INTEGER NOT NULL CHECK(amount_idr>0), reversed_ms INTEGER NOT NULL,
 debt_units INTEGER NOT NULL CHECK(debt_units>=0)
) STRICT;
CREATE TRIGGER dana_ledger_reversal_guard BEFORE INSERT ON dana_ledger_reversal BEGIN
 SELECT CASE WHEN length(NEW.event_id)<1 OR length(NEW.event_id)>128 OR EXISTS(SELECT 1 FROM dana_ledger_reversal WHERE invoice_id=NEW.invoice_id OR event_id=NEW.event_id) OR NOT EXISTS(
 SELECT 1 FROM dana_ledger_receipt r WHERE r.invoice_id=NEW.invoice_id AND r.amount_idr=NEW.amount_idr AND NEW.reversed_ms>=r.settled_ms AND NEW.reversed_ms>=COALESCE((SELECT max(used_ms) FROM dana_review_usage WHERE invoice_id=r.invoice_id),0) AND NEW.debt_units=COALESCE((SELECT sum(units) FROM dana_review_usage WHERE invoice_id=r.invoice_id),0) AND NEW.debt_units<=r.grant_units
 ) THEN RAISE(ABORT,'reversal mismatch') END;
END;
CREATE TRIGGER dana_ledger_reversal_apply AFTER INSERT ON dana_ledger_reversal BEGIN
 INSERT INTO dana_review_hold(invoice_id,reason) SELECT NEW.invoice_id,CASE NEW.kind WHEN 'refund' THEN 'refund' ELSE 'dispute' END WHERE NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id);
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'missing reversal hold') END;
END;
CREATE TRIGGER dana_ledger_reversal_no_update BEFORE UPDATE ON dana_ledger_reversal BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER dana_ledger_reversal_no_delete BEFORE DELETE ON dana_ledger_reversal BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER dana_ledger_reversed_owner_invoice BEFORE INSERT ON dana_review_invoice WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE TRIGGER dana_ledger_reversed_owner_grant BEFORE INSERT ON dana_review_grant WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE TRIGGER dana_ledger_reversed_owner_usage BEFORE INSERT ON dana_review_usage WHEN EXISTS(
 SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'owner reversal review'); END;
CREATE VIEW dana_ledger_review_debt AS SELECT r.owner_id,sum(v.debt_units) AS debt_units FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id GROUP BY r.owner_id;


-- Validated invariant source: evaluation/dana-unpaid-closure.sql blob af1fa74ac6c3a4d1c6d96f2325ba33afd3fb77b0
CREATE TABLE dana_review_unpaid_closure (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL, amount_idr INTEGER NOT NULL,
 evidence_id TEXT NOT NULL UNIQUE, verified_ms INTEGER NOT NULL,
 CHECK(length(evidence_id) BETWEEN 1 AND 128), CHECK(amount_idr>0)
) STRICT;
CREATE TRIGGER dana_unpaid_closure_guard BEFORE INSERT ON dana_review_unpaid_closure BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR evidence_id=NEW.evidence_id) OR NOT EXISTS(
 SELECT 1 FROM dana_review_invoice i WHERE i.invoice_id=NEW.invoice_id AND i.merchant_id=NEW.merchant_id AND i.client_id=NEW.client_id AND i.attempt_id=NEW.attempt_id AND i.provider_reference=NEW.provider_reference AND i.amount_idr=NEW.amount_idr AND NEW.verified_ms>=i.expires_ms
 AND NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=i.invoice_id OR (c.merchant_id=i.merchant_id AND (c.attempt_id=i.attempt_id OR c.provider_reference=i.provider_reference)))
 AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id)
 ) THEN RAISE(ABORT,'unpaid closure not eligible') END;
END;
CREATE TRIGGER dana_unpaid_closure_no_update BEFORE UPDATE ON dana_review_unpaid_closure BEGIN SELECT RAISE(ABORT,'immutable unpaid closure'); END;
CREATE TRIGGER dana_unpaid_closure_no_delete BEFORE DELETE ON dana_review_unpaid_closure BEGIN SELECT RAISE(ABORT,'immutable unpaid closure'); END;
CREATE TRIGGER dana_closed_invoice_candidate_fence BEFORE INSERT ON dana_production_review_candidate WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND (attempt_id=NEW.attempt_id OR provider_reference=NEW.provider_reference))) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
CREATE TRIGGER dana_closed_invoice_settlement_fence BEFORE INSERT ON dana_review_settlement WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND provider_reference=NEW.provider_reference)) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
DROP TRIGGER dana_invoice_insert_guard;
CREATE TRIGGER dana_invoice_insert_guard BEFORE INSERT ON dana_review_invoice BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id OR attempt_id=NEW.attempt_id) THEN RAISE(ABORT,'duplicate invoice') END;
 SELECT CASE WHEN NEW.provider_reference IS NOT NULL THEN RAISE(ABORT,'bind after create') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.owner_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id) AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure x WHERE x.invoice_id=i.invoice_id)) THEN RAISE(ABORT,'unresolved order') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id) THEN RAISE(ABORT,'closed invoice conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms AND s.sku='basic' AND NEW.sku='pro') THEN RAISE(ABORT,'cross plan') END;
END;
CREATE TRIGGER dana_closed_conflict_grant_fence BEFORE INSERT ON dana_review_grant WHEN EXISTS(
 SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;
CREATE TRIGGER dana_closed_conflict_usage_fence BEFORE INSERT ON dana_review_usage WHEN EXISTS(
 SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id
) BEGIN SELECT RAISE(ABORT,'closed invoice conflict'); END;


-- Validated invariant source: evaluation/dana-review-metering.sql blob 3ea36cf6db7a687452903cb9607c2faac4f93b7b
CREATE TABLE dana_review_meter_install_guard(ok INTEGER NOT NULL CHECK(ok=1)) STRICT;
INSERT INTO dana_review_meter_install_guard SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_usage) THEN 1 ELSE 0 END;
DROP TABLE dana_review_meter_install_guard;
CREATE TABLE dana_review_meter_hold (
 request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL,
 provider TEXT NOT NULL, model TEXT NOT NULL, rate_version TEXT NOT NULL,
 modality TEXT NOT NULL CHECK(modality IN ('text','image','voice','embedding','tool','external')),
 quote_json TEXT NOT NULL CHECK(json_valid(quote_json)),
 max_units INTEGER NOT NULL CHECK(max_units BETWEEN 1 AND 2000000),
 held_ms INTEGER NOT NULL CHECK(held_ms>=0)
) STRICT;
CREATE INDEX dana_review_meter_hold_invoice ON dana_review_meter_hold(invoice_id);
CREATE TABLE dana_review_meter_outcome (
 request_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_meter_hold(request_id),
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id), owner_id TEXT NOT NULL,
 provider TEXT NOT NULL, receipt_id TEXT NOT NULL CHECK(length(receipt_id) BETWEEN 1 AND 128),
 kind TEXT NOT NULL CHECK(kind IN ('measured','verified_no_charge')),
 units INTEGER NOT NULL CHECK((kind='measured' AND units>0) OR (kind='verified_no_charge' AND units=0)),
 final_ms INTEGER NOT NULL CHECK(final_ms>=0),
 UNIQUE(provider,receipt_id)
) STRICT;
CREATE VIEW dana_review_meter_balance AS
 SELECT g.invoice_id,g.owner_id,g.starts_ms,g.ends_ms,g.grant_units,
 COALESCE((SELECT sum(u.units) FROM dana_review_usage u WHERE u.invoice_id=g.invoice_id),0) AS spent_units,
 COALESCE((SELECT sum(h.max_units) FROM dana_review_meter_hold h WHERE h.invoice_id=g.invoice_id AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)),0) AS held_units
 FROM dana_review_grant g;
CREATE TRIGGER dana_meter_hold_guard BEFORE INSERT ON dana_review_meter_hold BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=NEW.request_id)
 OR EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_balance b JOIN dana_ledger_receipt r ON r.invoice_id=b.invoice_id AND r.owner_id=b.owner_id WHERE b.invoice_id=NEW.invoice_id AND b.owner_id=NEW.owner_id AND NEW.held_ms>=b.starts_ms AND NEW.held_ms<b.ends_ms AND NEW.max_units<=b.grant_units-b.spent_units-b.held_units)
 OR EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.held_ms)
 OR EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM dana_commercial_term_replacement r WHERE r.prior_invoice=NEW.invoice_id)
 OR EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders o JOIN dana_commercial_upgrade_offers q ON q.offer_id=o.offer_id
    WHERE q.source_term=NEW.invoice_id
    AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure c WHERE c.invoice_id=o.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure c WHERE c.invoice_id=o.invoice_id))
 OR EXISTS(SELECT 1 FROM dana_review_meter_hold h LEFT JOIN dana_review_meter_outcome o ON o.request_id=h.request_id WHERE h.invoice_id=NEW.invoice_id AND (h.held_ms>NEW.held_ms OR o.final_ms>NEW.held_ms))
 THEN RAISE(ABORT,'meter hold not eligible') END;
 SELECT CASE WHEN json_extract(NEW.quote_json,'$.provider') IS NOT NEW.provider OR json_extract(NEW.quote_json,'$.model') IS NOT NEW.model OR json_extract(NEW.quote_json,'$.version') IS NOT NEW.rate_version OR json_extract(NEW.quote_json,'$.modality') IS NOT NEW.modality OR json_extract(NEW.quote_json,'$.maxUnitsCost') IS NOT NEW.max_units THEN RAISE(ABORT,'meter quote mismatch') END;
END;
CREATE TRIGGER dana_meter_outcome_guard BEFORE INSERT ON dana_review_meter_outcome BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_outcome WHERE request_id=NEW.request_id OR (provider=NEW.provider AND receipt_id=NEW.receipt_id))
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h WHERE h.request_id=NEW.request_id AND h.invoice_id=NEW.invoice_id AND h.owner_id=NEW.owner_id AND h.provider=NEW.provider AND NEW.units<=h.max_units AND NEW.final_ms>=h.held_ms)
 THEN RAISE(ABORT,'meter outcome not eligible') END;
END;
CREATE TRIGGER dana_meter_usage_fence BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o JOIN dana_review_meter_hold h ON h.request_id=o.request_id WHERE o.request_id=NEW.request_id AND o.kind='measured' AND o.invoice_id=NEW.invoice_id AND o.owner_id=NEW.owner_id AND o.units=NEW.units AND o.final_ms=NEW.used_ms AND h.max_units>=NEW.units) THEN RAISE(ABORT,'meter outcome required') END;
END;
CREATE TRIGGER dana_meter_outcome_apply AFTER INSERT ON dana_review_meter_outcome WHEN NEW.kind='measured' BEGIN
 INSERT INTO dana_review_usage(request_id,invoice_id,owner_id,units,used_ms) VALUES(NEW.request_id,NEW.invoice_id,NEW.owner_id,NEW.units,NEW.final_ms);
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id AND invoice_id=NEW.invoice_id AND owner_id=NEW.owner_id AND units=NEW.units AND used_ms=NEW.final_ms) THEN RAISE(ABORT,'meter debit missing') END;
END;
CREATE TRIGGER dana_meter_hold_no_update BEFORE UPDATE ON dana_review_meter_hold BEGIN SELECT RAISE(ABORT,'immutable meter hold'); END;
CREATE TRIGGER dana_meter_hold_no_delete BEFORE DELETE ON dana_review_meter_hold BEGIN SELECT RAISE(ABORT,'immutable meter hold'); END;
CREATE TRIGGER dana_meter_outcome_no_update BEFORE UPDATE ON dana_review_meter_outcome BEGIN SELECT RAISE(ABORT,'immutable meter outcome'); END;
CREATE TRIGGER dana_meter_outcome_no_delete BEFORE DELETE ON dana_review_meter_outcome BEGIN SELECT RAISE(ABORT,'immutable meter outcome'); END;


-- Validated invariant source: evaluation/dana-review-create-dispatch.sql blob 654a7d97571ea2ee16654ec2d5c574545480178c
CREATE TABLE dana_review_create_dispatch (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id),
 owner_id TEXT NOT NULL, merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 external_id TEXT NOT NULL UNIQUE CHECK(length(external_id) BETWEEN 1 AND 36),
 request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
 dispatched_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER dana_review_create_dispatch_guard BEFORE INSERT ON dana_review_create_dispatch BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_create_dispatch WHERE invoice_id=NEW.invoice_id OR external_id=NEW.external_id)
 OR NOT EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.invoice_id=NEW.invoice_id AND i.owner_id=NEW.owner_id AND i.merchant_id=NEW.merchant_id AND i.client_id=NEW.client_id AND i.provider_reference IS NULL AND NEW.dispatched_ms>=i.issued_ms AND NEW.dispatched_ms<i.expires_ms AND NEW.dispatched_ms/1000<i.expires_ms/1000)
 THEN RAISE(ABORT,'create dispatch not eligible') END;
END;
CREATE TABLE dana_review_create_observation (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_create_dispatch(invoice_id),
 provider_reference TEXT NOT NULL, artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^0-9a-f]*'),
 observed_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER dana_review_create_observation_guard BEFORE INSERT ON dana_review_create_observation BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_create_observation WHERE invoice_id=NEW.invoice_id) OR NOT EXISTS(
 SELECT 1 FROM dana_review_create_dispatch d JOIN dana_review_invoice i ON i.invoice_id=d.invoice_id
 WHERE d.invoice_id=NEW.invoice_id AND i.provider_reference IS NULL AND NEW.observed_ms>=d.dispatched_ms
 AND length(NEW.provider_reference) BETWEEN 1 AND 64
 ) THEN RAISE(ABORT,'create observation not eligible') END;
END;
CREATE TRIGGER dana_review_create_observation_apply AFTER INSERT ON dana_review_create_observation BEGIN
 UPDATE dana_review_invoice SET provider_reference=NEW.provider_reference WHERE invoice_id=NEW.invoice_id AND provider_reference IS NULL;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id AND provider_reference=NEW.provider_reference) THEN RAISE(ABORT,'reference binding failed') END;
END;
CREATE TRIGGER dana_review_create_bind_fence BEFORE UPDATE ON dana_review_invoice WHEN NEW.provider_reference IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_create_observation o JOIN dana_review_create_dispatch d ON d.invoice_id=o.invoice_id WHERE o.invoice_id=NEW.invoice_id AND o.provider_reference=NEW.provider_reference AND d.owner_id=NEW.owner_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id) AND NOT EXISTS(SELECT 1 FROM dana_review_create_recovery r JOIN dana_review_create_dispatch d ON d.invoice_id=r.invoice_id WHERE r.invoice_id=NEW.invoice_id AND r.provider_reference=NEW.provider_reference AND d.owner_id=NEW.owner_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id) THEN RAISE(ABORT,'create observation required') END;
END;
CREATE TRIGGER dana_review_create_dispatch_no_update BEFORE UPDATE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_dispatch_no_delete BEFORE DELETE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_observation_no_update BEFORE UPDATE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
CREATE TRIGGER dana_review_create_observation_no_delete BEFORE DELETE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;

CREATE TABLE dana_review_create_tracked (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id)
) STRICT;
CREATE TRIGGER dana_review_create_track AFTER INSERT ON dana_review_invoice BEGIN
 INSERT INTO dana_review_create_tracked VALUES(NEW.invoice_id);
END;
CREATE TRIGGER dana_review_create_track_no_update BEFORE UPDATE ON dana_review_create_tracked BEGIN SELECT RAISE(ABORT,'immutable tracked invoice'); END;
CREATE TRIGGER dana_review_create_track_no_delete BEFORE DELETE ON dana_review_create_tracked BEGIN SELECT RAISE(ABORT,'immutable tracked invoice'); END;
CREATE TRIGGER dana_review_create_track_guard BEFORE INSERT ON dana_review_create_tracked WHEN EXISTS(SELECT 1 FROM dana_review_create_tracked WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'immutable tracked invoice'); END;
CREATE TABLE dana_review_unsent_closure (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_create_tracked(invoice_id),
 owner_id TEXT NOT NULL, merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, closed_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER dana_review_unsent_closure_guard BEFORE INSERT ON dana_review_unsent_closure BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_unsent_closure WHERE invoice_id=NEW.invoice_id) OR NOT EXISTS(
 SELECT 1 FROM dana_review_invoice i JOIN dana_review_create_tracked t ON t.invoice_id=i.invoice_id WHERE i.invoice_id=NEW.invoice_id AND i.owner_id=NEW.owner_id AND i.merchant_id=NEW.merchant_id AND i.client_id=NEW.client_id AND i.provider_reference IS NULL AND NEW.closed_ms>=i.expires_ms
 AND NOT EXISTS(SELECT 1 FROM dana_review_create_dispatch d WHERE d.invoice_id=i.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM dana_production_review_claim c WHERE c.invoice_id=i.invoice_id OR (c.merchant_id=i.merchant_id AND c.attempt_id=i.attempt_id))
 AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id)
 ) THEN RAISE(ABORT,'unsent closure not eligible') END;
END;
CREATE TRIGGER dana_review_unsent_closure_no_update BEFORE UPDATE ON dana_review_unsent_closure BEGIN SELECT RAISE(ABORT,'immutable unsent closure'); END;
CREATE TRIGGER dana_review_unsent_closure_no_delete BEFORE DELETE ON dana_review_unsent_closure BEGIN SELECT RAISE(ABORT,'immutable unsent closure'); END;
CREATE TRIGGER dana_review_unsent_dispatch_fence BEFORE INSERT ON dana_review_create_dispatch WHEN EXISTS(SELECT 1 FROM dana_review_unsent_closure WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'unsent invoice closed'); END;
CREATE TRIGGER dana_review_unsent_candidate_fence BEFORE INSERT ON dana_production_review_candidate WHEN EXISTS(SELECT 1 FROM dana_review_unsent_closure WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'unsent invoice conflict'); END;
DROP TRIGGER dana_invoice_insert_guard;
CREATE TRIGGER dana_invoice_insert_guard BEFORE INSERT ON dana_review_invoice BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id OR attempt_id=NEW.attempt_id) THEN RAISE(ABORT,'duplicate invoice') END;
 SELECT CASE WHEN NEW.provider_reference IS NOT NULL THEN RAISE(ABORT,'bind after create') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.owner_id=NEW.owner_id AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id) AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure x WHERE x.invoice_id=i.invoice_id) AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure x WHERE x.invoice_id=i.invoice_id)) THEN RAISE(ABORT,'unresolved order') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim c ON c.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id) THEN RAISE(ABORT,'closed invoice conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms) THEN RAISE(ABORT,'prior refund hold') END;
 SELECT CASE WHEN NEW.catalog_version<>'upgrade-pro-20261212-v1' AND EXISTS(SELECT 1 FROM bor_commercial_subscription_terms s WHERE s.user_id=NEW.owner_id AND s.ends_ms>NEW.issued_ms AND s.sku='basic' AND NEW.sku='pro') THEN RAISE(ABORT,'cross plan') END;
END;

CREATE TABLE dana_review_create_recovery (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_create_dispatch(invoice_id),
 provider_reference TEXT NOT NULL CHECK(length(provider_reference) BETWEEN 1 AND 64),
 original_external_id TEXT NOT NULL,
 observed_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER dana_review_create_recovery_guard BEFORE INSERT ON dana_review_create_recovery BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_create_recovery WHERE invoice_id=NEW.invoice_id) OR NOT EXISTS(
 SELECT 1 FROM dana_review_create_dispatch d JOIN dana_review_invoice i ON i.invoice_id=d.invoice_id
 WHERE d.invoice_id=NEW.invoice_id AND d.external_id=NEW.original_external_id AND i.provider_reference IS NULL
 AND NEW.observed_ms>=d.dispatched_ms AND NOT EXISTS(SELECT 1 FROM dana_review_create_observation o WHERE o.invoice_id=i.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure x WHERE x.invoice_id=i.invoice_id)
 ) THEN RAISE(ABORT,'create recovery not eligible') END;
END;
CREATE TRIGGER dana_review_create_recovery_apply AFTER INSERT ON dana_review_create_recovery BEGIN
 UPDATE dana_review_invoice SET provider_reference=NEW.provider_reference WHERE invoice_id=NEW.invoice_id AND provider_reference IS NULL;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id AND provider_reference=NEW.provider_reference) THEN RAISE(ABORT,'reference recovery failed') END;
END;
CREATE TRIGGER dana_review_create_recovery_no_update BEFORE UPDATE ON dana_review_create_recovery BEGIN SELECT RAISE(ABORT,'immutable recovery'); END;
CREATE TRIGGER dana_review_create_recovery_no_delete BEFORE DELETE ON dana_review_create_recovery BEGIN SELECT RAISE(ABORT,'immutable recovery'); END;

CREATE TABLE dana_review_callback_reference_lease (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_create_dispatch(invoice_id),
 attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 6),
 lease_until_ms INTEGER NOT NULL,
 next_ms INTEGER NOT NULL CHECK(next_ms>=lease_until_ms),
 token TEXT NOT NULL UNIQUE
) STRICT;
CREATE TRIGGER dana_callback_reference_lease_no_delete BEFORE DELETE ON dana_review_callback_reference_lease BEGIN SELECT RAISE(ABORT,'retained reference recovery lease'); END;
CREATE TRIGGER dana_callback_reference_lease_insert_guard BEFORE INSERT ON dana_review_callback_reference_lease BEGIN
 SELECT CASE WHEN NEW.attempts<>1 OR EXISTS(SELECT 1 FROM dana_review_callback_reference_lease WHERE invoice_id=NEW.invoice_id)
 OR NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_create_dispatch d ON d.invoice_id=i.invoice_id WHERE i.invoice_id=NEW.invoice_id AND i.provider_reference IS NULL)
 THEN RAISE(ABORT,'invalid reference recovery lease') END;
END;
CREATE TRIGGER dana_callback_reference_lease_update_guard BEFORE UPDATE ON dana_review_callback_reference_lease BEGIN
 SELECT CASE WHEN NEW.invoice_id<>OLD.invoice_id OR NEW.attempts<>OLD.attempts+1 OR NEW.lease_until_ms<OLD.next_ms+60000 OR NEW.next_ms<NEW.lease_until_ms OR NEW.token=OLD.token
 THEN RAISE(ABORT,'invalid reference recovery retry') END;
END;

-- Authenticated production notice provenance; populated only by the server
-- after RSA verification of the real callback. Never import synthetic/pilot rows.
CREATE TABLE dana_commercial_notice (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
 provider_reference TEXT NOT NULL, amount_idr INTEGER NOT NULL,
 signed_sha256 TEXT NOT NULL CHECK(length(signed_sha256)=64 AND signed_sha256 NOT GLOB '*[^0-9a-f]*'),
 received_ms INTEGER NOT NULL,
 UNIQUE(merchant_id,attempt_id),UNIQUE(merchant_id,provider_reference)
) STRICT;
CREATE TRIGGER dana_commercial_notice_guard BEFORE INSERT ON dana_commercial_notice BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_commercial_notice WHERE invoice_id=NEW.invoice_id OR (merchant_id=NEW.merchant_id AND (attempt_id=NEW.attempt_id OR provider_reference=NEW.provider_reference)))
 OR NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_create_dispatch d ON d.invoice_id=i.invoice_id JOIN dana_review_create_tracked t ON t.invoice_id=i.invoice_id
 WHERE i.invoice_id=NEW.invoice_id AND i.merchant_id=NEW.merchant_id AND i.client_id=NEW.client_id AND i.attempt_id=NEW.attempt_id AND i.provider_reference=NEW.provider_reference AND i.amount_idr=NEW.amount_idr AND NEW.received_ms>=d.dispatched_ms
 AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure x WHERE x.invoice_id=i.invoice_id))
 THEN RAISE(ABORT,'commercial notice scope mismatch') END;
END;
CREATE TRIGGER dana_commercial_notice_no_update BEFORE UPDATE ON dana_commercial_notice BEGIN SELECT RAISE(ABORT,'immutable commercial notice'); END;
CREATE TRIGGER dana_commercial_notice_no_delete BEFORE DELETE ON dana_commercial_notice BEGIN SELECT RAISE(ABORT,'immutable commercial notice'); END;
CREATE TRIGGER dana_commercial_claim_fence BEFORE INSERT ON dana_production_review_claim BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_commercial_notice n WHERE n.invoice_id=NEW.invoice_id AND n.merchant_id=NEW.merchant_id AND n.attempt_id=NEW.attempt_id AND n.provider_reference=NEW.provider_reference AND n.amount_idr=NEW.amount_idr) THEN RAISE(ABORT,'authenticated production notice required') END;
END;
CREATE TABLE dana_commercial_payment_proof (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_production_review_candidate(invoice_id),
 notice_sha256 TEXT NOT NULL CHECK(length(notice_sha256)=64 AND notice_sha256 NOT GLOB '*[^0-9a-f]*'),
 query_sha256 TEXT NOT NULL CHECK(length(query_sha256)=64 AND query_sha256 NOT GLOB '*[^0-9a-f]*'),
 paid_ms INTEGER NOT NULL, verified_ms INTEGER NOT NULL CHECK(verified_ms>=paid_ms),
 origin TEXT NOT NULL CHECK(origin='dana-production-signed-notify-query')
) STRICT;
CREATE TRIGGER dana_commercial_proof_guard BEFORE INSERT ON dana_commercial_payment_proof BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_commercial_payment_proof WHERE invoice_id=NEW.invoice_id)
 OR NOT EXISTS(SELECT 1 FROM dana_commercial_notice n JOIN dana_production_review_candidate c ON c.invoice_id=n.invoice_id JOIN dana_review_invoice i ON i.invoice_id=n.invoice_id
 WHERE n.invoice_id=NEW.invoice_id AND n.signed_sha256=NEW.notice_sha256 AND n.merchant_id=c.merchant_id AND n.attempt_id=c.attempt_id AND n.provider_reference=c.provider_reference
 AND json_extract(c.evidence_json,'$.paidAtMs')=NEW.paid_ms AND json_extract(c.evidence_json,'$.amountIdr')=n.amount_idr
 AND json_extract(c.evidence_json,'$.ownerId')=i.owner_id AND json_extract(c.evidence_json,'$.clientId')=n.client_id AND NEW.verified_ms>=n.received_ms
 AND NOT EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=n.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure x WHERE x.invoice_id=n.invoice_id))
 THEN RAISE(ABORT,'authoritative commercial proof required') END;
END;
CREATE TRIGGER dana_commercial_proof_no_update BEFORE UPDATE ON dana_commercial_payment_proof BEGIN SELECT RAISE(ABORT,'immutable commercial proof'); END;
CREATE TRIGGER dana_commercial_proof_no_delete BEFORE DELETE ON dana_commercial_payment_proof BEGIN SELECT RAISE(ABORT,'immutable commercial proof'); END;
CREATE TRIGGER dana_commercial_settlement_fence BEFORE INSERT ON dana_review_settlement BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_commercial_payment_proof p WHERE p.invoice_id=NEW.invoice_id) THEN RAISE(ABORT,'commercial settlement proof required') END;
END;
CREATE TRIGGER dana_commercial_grant_fence BEFORE INSERT ON dana_review_grant BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_commercial_payment_proof p WHERE p.invoice_id=NEW.invoice_id AND p.verified_ms<=NEW.settled_ms) THEN RAISE(ABORT,'commercial grant proof required') END;
END;
CREATE TABLE dana_commercial_upgrade_offers (
 offer_id TEXT PRIMARY KEY NOT NULL, source_term TEXT NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL, merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 remaining_units INTEGER NOT NULL CHECK(remaining_units BETWEEN 0 AND 500000),
 amount_idr INTEGER NOT NULL CHECK(amount_idr BETWEEN 110346 AND 183727),
 price_micro_usd INTEGER NOT NULL CHECK(price_micro_usd BETWEEN 6000000 AND 9990000),
 quoted_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL CHECK(expires_ms-quoted_ms=120000)
) STRICT;
CREATE TABLE dana_commercial_upgrade_orders (
 invoice_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_invoice(invoice_id) DEFERRABLE INITIALLY DEFERRED,
 offer_id TEXT NOT NULL UNIQUE REFERENCES dana_commercial_upgrade_offers(offer_id),
 accepted_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE dana_commercial_term_replacement (
 prior_invoice TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_grant(invoice_id),
 upgrade_invoice TEXT NOT NULL UNIQUE REFERENCES dana_review_grant(invoice_id),
 replaced_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER dana_upgrade_offer_immutable_update BEFORE UPDATE ON dana_commercial_upgrade_offers BEGIN SELECT RAISE(ABORT,'immutable upgrade offer'); END;
CREATE TRIGGER dana_upgrade_offer_immutable_delete BEFORE DELETE ON dana_commercial_upgrade_offers BEGIN SELECT RAISE(ABORT,'immutable upgrade offer'); END;
CREATE TRIGGER dana_upgrade_offer_no_replace BEFORE INSERT ON dana_commercial_upgrade_offers
 WHEN EXISTS(SELECT 1 FROM dana_commercial_upgrade_offers WHERE offer_id=NEW.offer_id) BEGIN SELECT RAISE(ABORT,'immutable upgrade offer'); END;
CREATE TRIGGER dana_upgrade_order_immutable_update BEFORE UPDATE ON dana_commercial_upgrade_orders BEGIN SELECT RAISE(ABORT,'immutable upgrade order'); END;
CREATE TRIGGER dana_upgrade_order_immutable_delete BEFORE DELETE ON dana_commercial_upgrade_orders BEGIN SELECT RAISE(ABORT,'immutable upgrade order'); END;
CREATE TRIGGER dana_upgrade_order_insert_guard BEFORE INSERT ON dana_commercial_upgrade_orders
 WHEN EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders WHERE invoice_id=NEW.invoice_id OR offer_id=NEW.offer_id)
 OR EXISTS(SELECT 1 FROM dana_review_invoice WHERE invoice_id=NEW.invoice_id) BEGIN SELECT RAISE(ABORT,'immutable upgrade order'); END;
CREATE TRIGGER dana_term_replacement_no_update BEFORE UPDATE ON dana_commercial_term_replacement BEGIN SELECT RAISE(ABORT,'immutable term replacement'); END;
CREATE TRIGGER dana_term_replacement_no_delete BEFORE DELETE ON dana_commercial_term_replacement BEGIN SELECT RAISE(ABORT,'immutable term replacement'); END;
CREATE TRIGGER dana_upgrade_invoice_guard BEFORE INSERT ON dana_review_invoice WHEN NEW.catalog_version='upgrade-pro-20261212-v1' BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM dana_commercial_upgrade_orders o JOIN dana_commercial_upgrade_offers q ON q.offer_id=o.offer_id
  JOIN bor_commercial_subscription_terms t ON t.order_id=q.source_term AND t.user_id=q.owner_id AND t.sku='basic'
  JOIN dana_review_invoice old ON old.invoice_id=t.order_id
  JOIN dana_review_meter_balance b ON b.invoice_id=t.order_id AND b.owner_id=t.user_id
  WHERE o.invoice_id=NEW.invoice_id AND o.accepted_ms=NEW.issued_ms AND NEW.issued_ms>=q.quoted_ms AND NEW.issued_ms<q.expires_ms
   AND q.owner_id=NEW.owner_id AND q.merchant_id=NEW.merchant_id AND q.client_id=NEW.client_id
   AND old.merchant_id=q.merchant_id AND old.client_id=q.client_id
   AND q.amount_idr=NEW.amount_idr AND q.price_micro_usd=NEW.price_micro_usd
   AND t.starts_ms<=NEW.issued_ms AND NEW.expires_ms<=t.ends_ms
   AND b.held_units=0 AND b.grant_units-b.spent_units=q.remaining_units
   AND NOT EXISTS(SELECT 1 FROM bor_commercial_subscription_terms f WHERE f.user_id=t.user_id AND f.starts_ms>NEW.issued_ms)
   AND NOT EXISTS(SELECT 1 FROM dana_ledger_reversal v JOIN dana_ledger_receipt r ON r.invoice_id=v.invoice_id WHERE r.owner_id=t.user_id)
 ) THEN RAISE(ABORT,'upgrade offer changed') END;
END;
CREATE TRIGGER dana_upgrade_replacement_guard BEFORE INSERT ON dana_commercial_term_replacement BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_commercial_term_replacement WHERE prior_invoice=NEW.prior_invoice OR upgrade_invoice=NEW.upgrade_invoice)
  OR NOT EXISTS(
  SELECT 1 FROM dana_commercial_upgrade_orders o JOIN dana_commercial_upgrade_offers q ON q.offer_id=o.offer_id
   JOIN dana_review_invoice i ON i.invoice_id=o.invoice_id AND i.catalog_version='upgrade-pro-20261212-v1'
   JOIN dana_review_grant n ON n.invoice_id=i.invoice_id AND n.owner_id=q.owner_id
   JOIN dana_review_grant p ON p.invoice_id=q.source_term AND p.owner_id=q.owner_id
   JOIN dana_commercial_payment_proof proof ON proof.invoice_id=n.invoice_id
   WHERE o.invoice_id=NEW.upgrade_invoice AND q.source_term=NEW.prior_invoice AND n.starts_ms=n.settled_ms
    AND n.settled_ms=NEW.replaced_ms AND proof.paid_ms<p.ends_ms
 ) THEN RAISE(ABORT,'upgrade replacement evidence required') END;
END;
CREATE TRIGGER dana_upgrade_replace_after_grant AFTER INSERT ON dana_review_grant
 WHEN EXISTS(SELECT 1 FROM dana_review_invoice i WHERE i.invoice_id=NEW.invoice_id AND i.catalog_version='upgrade-pro-20261212-v1') BEGIN
 INSERT INTO dana_commercial_term_replacement
 SELECT q.source_term,NEW.invoice_id,NEW.settled_ms FROM dana_commercial_upgrade_orders o JOIN dana_commercial_upgrade_offers q ON q.offer_id=o.offer_id WHERE o.invoice_id=NEW.invoice_id;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_commercial_term_replacement WHERE upgrade_invoice=NEW.invoice_id) THEN RAISE(ABORT,'upgrade replacement missing') END;
END;
-- Canonical commercial subscription projection, not a second mutable grant
-- ledger. Future periods remain queued and held/reversed terms are frozen.
CREATE VIEW bor_commercial_credit_lots AS
 SELECT g.invoice_id AS order_id,g.owner_id AS user_id,s.sku,g.starts_ms,min(g.ends_ms,COALESCE(x.replaced_ms,g.ends_ms)) AS ends_ms,g.grant_units,g.settled_ms,p.paid_ms
 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id AND s.owner_id=g.owner_id
 JOIN dana_commercial_payment_proof p ON p.invoice_id=g.invoice_id JOIN dana_ledger_receipt r ON r.invoice_id=g.invoice_id AND r.owner_id=g.owner_id
 LEFT JOIN dana_commercial_term_replacement x ON x.prior_invoice=g.invoice_id;
CREATE VIEW bor_commercial_subscription_terms AS
 SELECT * FROM bor_commercial_credit_lots WHERE sku IN ('basic','pro');
