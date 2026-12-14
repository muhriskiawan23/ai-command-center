-- Additive LOCAL SQLite fixture only; never execute as a production migration.
CREATE TABLE company_official_invoice_fixture (
 order_id TEXT PRIMARY KEY NOT NULL CHECK(length(order_id) BETWEEN 1 AND 128),
 user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 6 AND 128 AND user_id NOT GLOB '*[^0-9]*'),
 sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),
 catalog_version TEXT NOT NULL CHECK(catalog_version='official-20261209-v1'),
 issued_ms INTEGER NOT NULL CHECK(issued_ms>=1796817257245),
 expires_ms INTEGER NOT NULL CHECK(expires_ms>issued_ms AND expires_ms-issued_ms<=900000 AND expires_ms<=253399708799999),
 amount_idr INTEGER NOT NULL,
 price_micro_usd INTEGER NOT NULL,
 grant_units INTEGER NOT NULL,
 CHECK((sku='basic' AND amount_idr=73381 AND price_micro_usd=3990000 AND grant_units=500000)
 OR (sku='pro' AND amount_idr=183727 AND price_micro_usd=9990000 AND grant_units=2000000))
) STRICT;
CREATE TRIGGER company_official_invoice_no_update BEFORE UPDATE ON company_official_invoice_fixture
BEGIN SELECT RAISE(ABORT,'immutable official invoice'); END;
CREATE TRIGGER company_official_invoice_no_delete BEFORE DELETE ON company_official_invoice_fixture
BEGIN SELECT RAISE(ABORT,'immutable official invoice'); END;
CREATE TRIGGER company_official_invoice_replay BEFORE INSERT ON company_official_invoice_fixture
WHEN EXISTS(SELECT 1 FROM company_official_invoice_fixture WHERE order_id=NEW.order_id)
BEGIN SELECT CASE WHEN EXISTS(SELECT 1 FROM company_official_invoice_fixture WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND sku=NEW.sku AND catalog_version=NEW.catalog_version AND issued_ms=NEW.issued_ms AND expires_ms=NEW.expires_ms AND amount_idr=NEW.amount_idr AND price_micro_usd=NEW.price_micro_usd AND grant_units=NEW.grant_units)
 THEN RAISE(IGNORE) ELSE RAISE(ABORT,'invoice replay conflict') END; END;
CREATE TABLE company_official_settlement_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_official_invoice_fixture(order_id),
 user_id TEXT NOT NULL,
 receipt_ref TEXT NOT NULL UNIQUE CHECK(length(receipt_ref) BETWEEN 1 AND 128),
 amount_idr INTEGER NOT NULL,
 paid_ms INTEGER NOT NULL CHECK(paid_ms BETWEEN 0 AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_merchant_fixture')
) STRICT;
-- Phase 1 quote admission in the SAME statement as the immutable invoice.
-- Existing exact replay is handled by the original invoice replay trigger.
-- Trusted server clock only; no customer-supplied timestamps in a live adapter.
CREATE TRIGGER company_official_invoice_phase_one_guard BEFORE INSERT ON company_official_invoice_fixture
WHEN NOT EXISTS(SELECT 1 FROM company_official_invoice_fixture WHERE order_id=NEW.order_id)
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_terms t
 WHERE t.user_id=NEW.user_id AND t.ends_ms>NEW.issued_ms AND t.sku<>NEW.sku)
 THEN RAISE(ABORT,'phase two plan change unavailable before invoice') END;
 -- Incompatible unresolved quotes must not be payable concurrently. This is
 -- a synthetic admission fence, not a provider-confirmed cancellation.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_official_invoice_fixture i
 WHERE i.user_id=NEW.user_id AND i.sku<>NEW.sku AND i.expires_ms>NEW.issued_ms
 AND NOT EXISTS(SELECT 1 FROM company_official_settlement_fixture s WHERE s.order_id=i.order_id))
 THEN RAISE(ABORT,'incompatible open invoice requires reconciliation') END;
END;
CREATE TRIGGER company_official_settlement_no_update BEFORE UPDATE ON company_official_settlement_fixture
BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER company_official_settlement_no_delete BEFORE DELETE ON company_official_settlement_fixture
BEGIN SELECT RAISE(ABORT,'immutable settlement'); END;
CREATE TRIGGER company_official_settlement_replay BEFORE INSERT ON company_official_settlement_fixture
WHEN EXISTS(SELECT 1 FROM company_official_settlement_fixture WHERE order_id=NEW.order_id OR receipt_ref=NEW.receipt_ref)
BEGIN SELECT CASE WHEN EXISTS(SELECT 1 FROM company_official_settlement_fixture WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND receipt_ref=NEW.receipt_ref AND amount_idr=NEW.amount_idr AND paid_ms=NEW.paid_ms AND source=NEW.source)
 THEN RAISE(IGNORE) ELSE RAISE(ABORT,'settlement replay conflict') END; END;
CREATE TRIGGER company_official_settlement_guard BEFORE INSERT ON company_official_settlement_fixture
WHEN NOT EXISTS(SELECT 1 FROM company_official_settlement_fixture WHERE order_id=NEW.order_id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_official_invoice_fixture i WHERE i.order_id=NEW.order_id AND i.user_id=NEW.user_id AND i.amount_idr=NEW.amount_idr AND i.issued_ms<=NEW.paid_ms AND NEW.paid_ms<i.expires_ms)
 THEN RAISE(ABORT,'invoice mismatch or expired') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_finance_daily_checkpoint WHERE cutoff_ms>NEW.paid_ms)
 THEN RAISE(ABORT,'closed period requires reconciliation') END;
 -- Serialize scheduling with receipt insertion. Old, ambiguous or Phase 2
 -- schedules are held for review instead of changing an already paid term.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_official_settlement_fixture s WHERE s.user_id=NEW.user_id AND s.paid_ms>NEW.paid_ms)
 THEN RAISE(ABORT,'backdated settlement requires reconciliation') END;
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM company_credit_terms t JOIN company_official_invoice_fixture i ON i.order_id=NEW.order_id
 WHERE t.user_id=NEW.user_id AND t.ends_ms>NEW.paid_ms
 AND (t.sku<>i.sku OR t.ends_ms-t.starts_ms<>2592000000 OR NOT EXISTS(
 SELECT 1 FROM company_official_settlement_fixture s JOIN company_official_invoice_fixture previous ON previous.order_id=s.order_id
 WHERE s.order_id=t.order_id AND s.user_id=t.user_id AND previous.sku=t.sku
 AND previous.grant_units=t.grant_units AND previous.catalog_version=i.catalog_version))
 ) THEN RAISE(ABORT,'paid schedule requires review') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_terms t
 WHERE t.user_id=NEW.user_id AND t.starts_ms>NEW.paid_ms
 AND NOT EXISTS(SELECT 1 FROM company_credit_terms p WHERE p.user_id=t.user_id
 AND p.ends_ms=t.starts_ms AND p.ends_ms>NEW.paid_ms))
 THEN RAISE(ABORT,'noncontiguous future period requires review') END;
 SELECT CASE WHEN COALESCE((SELECT MAX(t.ends_ms) FROM company_credit_terms t WHERE t.user_id=NEW.user_id),0)>253399708799999
 THEN RAISE(ABORT,'term exceeds supported time range') END;
END;
-- Both existing finance receipt and term insert are part of the SAME SQLite statement.
-- Existing term overlap, receipt reference and top-up guards abort the entire transaction.
CREATE TRIGGER company_official_settlement_apply AFTER INSERT ON company_official_settlement_fixture
BEGIN
 INSERT INTO company_credit_terms(term_id,order_id,user_id,sku,starts_ms,ends_ms,grant_units)
 SELECT 'official:'||i.order_id,i.order_id,i.user_id,i.sku,MAX(NEW.paid_ms,COALESCE((SELECT MAX(t.ends_ms) FROM company_credit_terms t WHERE t.user_id=NEW.user_id),0)),MAX(NEW.paid_ms,COALESCE((SELECT MAX(t.ends_ms) FROM company_credit_terms t WHERE t.user_id=NEW.user_id),0))+2592000000,i.grant_units
 FROM company_official_invoice_fixture i WHERE i.order_id=NEW.order_id;
 INSERT INTO company_subscription_receipt_fixture(order_id,user_id,receipt_ref,paid_ms,record_json)
 SELECT i.order_id,i.user_id,NEW.receipt_ref,NEW.paid_ms,
 json_object('quote',json_object('plan',json_object('sku',i.sku,'version',i.catalog_version,
 'effectiveAtMs',1796817257245,'priceMicroUsd',CAST(i.price_micro_usd AS TEXT),
 'maxProviderMicroUsd',CAST(i.grant_units AS TEXT),'credits',CAST(i.grant_units/1000 AS TEXT),'maxCostMicroUsdPerCredit','1000'),
 'orderId',i.order_id,'userId',i.user_id,'issuedAtMs',i.issued_ms,'expiresAtMs',i.expires_ms,
 'fxMicroIdrPerUsd','18391000000','fxSource','catalog-20261209','amountIdr',CAST(i.amount_idr AS TEXT)),
 'payment',json_object('source',NEW.source,'status','settled','currency','IDR','orderId',i.order_id,
 'amountIdr',CAST(NEW.amount_idr AS TEXT),'paidAtMs',NEW.paid_ms,'reference',NEW.receipt_ref),
 'term',json_object('startMs',t.starts_ms,'endMs',t.ends_ms))
 FROM company_official_invoice_fixture i JOIN company_credit_terms t ON t.order_id=i.order_id AND t.user_id=i.user_id WHERE i.order_id=NEW.order_id;
END;
