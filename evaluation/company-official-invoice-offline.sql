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
END;
-- Both existing finance receipt and term insert are part of the SAME SQLite statement.
-- Existing term overlap, receipt reference and top-up guards abort the entire transaction.
CREATE TRIGGER company_official_settlement_apply AFTER INSERT ON company_official_settlement_fixture
BEGIN
 INSERT INTO company_credit_terms(term_id,order_id,user_id,sku,starts_ms,ends_ms,grant_units)
 SELECT 'official:'||i.order_id,i.order_id,i.user_id,i.sku,NEW.paid_ms,NEW.paid_ms+2592000000,i.grant_units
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
 'term',json_object('startMs',NEW.paid_ms,'endMs',NEW.paid_ms+2592000000))
 FROM company_official_invoice_fixture i WHERE i.order_id=NEW.order_id;
END;
