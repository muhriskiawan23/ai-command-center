-- Offline invoice reservation. Expiry alone never proves an unpaid order.
CREATE TABLE dana_review_invoice (
 invoice_id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),
 attempt_id TEXT NOT NULL UNIQUE, merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('hosted','qris')), catalog_version TEXT NOT NULL CHECK(catalog_version='official-20261209-v1'),
 price_micro_usd INTEGER NOT NULL, amount_idr INTEGER NOT NULL, grant_units INTEGER NOT NULL, fx TEXT NOT NULL CHECK(fx='18391'),
 issued_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL CHECK(expires_ms-issued_ms=900000),
 provider_reference TEXT, store_id TEXT, CHECK((mode='hosted' AND store_id IS NULL) OR (mode='qris' AND store_id IS NOT NULL AND length(store_id) BETWEEN 1 AND 64 AND length(attempt_id)<=25)), UNIQUE(merchant_id,provider_reference),
 CHECK((sku='basic' AND price_micro_usd=3990000 AND amount_idr=73381 AND grant_units=500000) OR (sku='pro' AND price_micro_usd=9990000 AND amount_idr=183727 AND grant_units=2000000))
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
