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
