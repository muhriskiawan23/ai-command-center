-- Sandbox schema candidate only. Do not apply to production.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS doku_sandbox_orders (
 invoice_id TEXT PRIMARY KEY NOT NULL,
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
CREATE INDEX IF NOT EXISTS doku_sandbox_orders_account ON doku_sandbox_orders(account_id,created_at_ms);
CREATE TABLE IF NOT EXISTS doku_sandbox_notifications (
 request_id TEXT PRIMARY KEY NOT NULL,
 body_digest TEXT NOT NULL,
 received_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doku_sandbox_grants (
 invoice_id TEXT PRIMARY KEY NOT NULL,
 account_id TEXT NOT NULL,
 credits INTEGER NOT NULL,
 period_days INTEGER NOT NULL,
 verified_at_ms INTEGER NOT NULL,
 FOREIGN KEY(invoice_id,account_id,credits,period_days) REFERENCES doku_sandbox_orders(invoice_id,account_id,credits,period_days)
);
-- A sandbox grant and its order transition occur in the same SQL statement.
-- Caller must independently authenticate and verify payment before inserting.
CREATE TRIGGER IF NOT EXISTS doku_sandbox_grant_pending
BEFORE INSERT ON doku_sandbox_grants
BEGIN
 SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM doku_sandbox_orders WHERE invoice_id=NEW.invoice_id AND status='pending') THEN RAISE(ABORT,'order not pending') END;
END;
CREATE TRIGGER IF NOT EXISTS doku_sandbox_grant_paid
AFTER INSERT ON doku_sandbox_grants
BEGIN
 UPDATE doku_sandbox_orders SET status='paid' WHERE invoice_id=NEW.invoice_id;
END;
-- This ledger does not update real user balances or subscriptions.
