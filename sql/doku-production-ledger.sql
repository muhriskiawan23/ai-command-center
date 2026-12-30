-- Production payment ledger. Apply only to the dedicated empty DOKU production D1.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS doku_production_orders (
 invoice_id TEXT PRIMARY KEY NOT NULL CHECK(length(invoice_id)=30 AND substr(invoice_id,1,7)='borprd1' AND substr(invoice_id,8) NOT GLOB '*[^0-9a-f]*'),
 account_id TEXT NOT NULL,
 sku TEXT NOT NULL CHECK (sku IN ('basic','pro')),
 catalog_version TEXT NOT NULL,
 amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
 currency TEXT NOT NULL CHECK (currency = 'IDR'),
 credits INTEGER NOT NULL CHECK (credits > 0),
 period_days INTEGER NOT NULL CHECK (period_days = 30),
 created_at_ms INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','review','refunded')),
 UNIQUE(invoice_id,account_id,credits,period_days)
);
CREATE INDEX IF NOT EXISTS doku_production_orders_account ON doku_production_orders(account_id,created_at_ms);
CREATE TABLE IF NOT EXISTS doku_production_notifications (
 request_id TEXT PRIMARY KEY NOT NULL,
 body_digest TEXT NOT NULL,
 received_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doku_production_grants (
 invoice_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 credits INTEGER NOT NULL,
 period_days INTEGER NOT NULL,
 verified_at_ms INTEGER NOT NULL,
 FOREIGN KEY(invoice_id,account_id,credits,period_days) REFERENCES doku_production_orders(invoice_id,account_id,credits,period_days)
);
-- A verified live grant and its order transition occur in the same SQL statement.
-- Caller must independently authenticate and verify payment before inserting.
CREATE TRIGGER IF NOT EXISTS doku_production_grant_pending
BEFORE INSERT ON doku_production_grants
BEGIN
 SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM doku_production_orders WHERE invoice_id=NEW.invoice_id AND status IN ('pending','expired')) THEN RAISE(ABORT,'order not eligible for verified grant') END;
END;
CREATE TRIGGER IF NOT EXISTS doku_production_grant_paid
AFTER INSERT ON doku_production_grants
BEGIN
 UPDATE doku_production_orders SET status='paid' WHERE invoice_id=NEW.invoice_id;
END;
-- Grant, verified purchase and subscription term must commit in one D1 transaction.

CREATE UNIQUE INDEX doku_production_one_open_order ON doku_production_orders(account_id) WHERE status IN ('pending','review');
CREATE TRIGGER doku_production_order_snapshot_immutable BEFORE UPDATE ON doku_production_orders
WHEN NEW.invoice_id<>OLD.invoice_id OR NEW.account_id<>OLD.account_id OR NEW.sku<>OLD.sku OR NEW.catalog_version<>OLD.catalog_version
 OR NEW.amount_idr<>OLD.amount_idr OR NEW.currency<>OLD.currency OR NEW.credits<>OLD.credits OR NEW.period_days<>OLD.period_days OR NEW.created_at_ms<>OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'immutable production order snapshot'); END;
CREATE TRIGGER doku_production_order_no_delete BEFORE DELETE ON doku_production_orders BEGIN SELECT RAISE(ABORT,'immutable production order'); END;
-- Additive production-only encrypted checkout URL cache. The invoice owns the link.
CREATE TABLE IF NOT EXISTS doku_production_checkout_link (
 invoice_id TEXT PRIMARY KEY REFERENCES doku_production_orders(invoice_id),
 sealed TEXT NOT NULL
);

CREATE TABLE doku_production_identity (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 environment TEXT NOT NULL CHECK(environment='production'),
 ledger_id TEXT NOT NULL CHECK(ledger_id='d5834173-1608-402e-ba89-9f09c316e0f9')
) STRICT;
INSERT INTO doku_production_identity VALUES(1,'production','d5834173-1608-402e-ba89-9f09c316e0f9');
CREATE TRIGGER doku_production_identity_immutable BEFORE UPDATE ON doku_production_identity BEGIN SELECT RAISE(ABORT,'immutable ledger identity'); END;
CREATE TRIGGER doku_production_identity_no_delete BEFORE DELETE ON doku_production_identity BEGIN SELECT RAISE(ABORT,'immutable ledger identity'); END;
CREATE TRIGGER doku_production_purchase_guard BEFORE INSERT ON doku_verified_purchase
BEGIN
 SELECT CASE WHEN substr(NEW.provider_reference,1,11)<>'production:' OR NOT EXISTS(
  SELECT 1 FROM doku_production_orders o JOIN doku_production_grants g USING(invoice_id)
  WHERE o.invoice_id=NEW.invoice_id AND o.account_id=NEW.account_id AND o.sku=NEW.sku
  AND o.amount_idr=NEW.amount_idr AND o.credits=NEW.credits AND o.catalog_version=NEW.catalog_version
  AND o.status='paid' AND g.verified_at_ms=NEW.verified_at_ms
 ) THEN RAISE(ABORT,'verified production order required') END;
END;
