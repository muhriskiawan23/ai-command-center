-- LOCAL synthetic fixture extension only. Never apply to production or remote D1.
-- DANA observations are deliberately NOT company settlement or accounting receipts.
CREATE TABLE company_dana_observation_inbox_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_official_invoice_fixture(order_id),
 user_id TEXT NOT NULL,
 catalog_version TEXT NOT NULL CHECK(catalog_version='official-20261209-v1'),
 merchant_id TEXT NOT NULL CHECK(length(merchant_id) BETWEEN 1 AND 64),
 client_id TEXT NOT NULL CHECK(length(client_id) BETWEEN 1 AND 36),
 attempt_id TEXT NOT NULL CHECK(length(attempt_id) BETWEEN 1 AND 64),
 provider_reference TEXT NOT NULL CHECK(length(provider_reference) BETWEEN 1 AND 64),
 mode TEXT NOT NULL CHECK(mode IN ('hosted','qris')),
 amount_idr INTEGER NOT NULL CHECK(amount_idr IN (73381,183727)),
 issued_ms INTEGER NOT NULL,
 expires_ms INTEGER NOT NULL,
 paid_ms INTEGER NOT NULL CHECK(paid_ms>=issued_ms AND paid_ms<expires_ms),
 completed_ms INTEGER NOT NULL CHECK(completed_ms>=paid_ms),
 received_ms INTEGER NOT NULL CHECK(received_ms>=completed_ms AND received_ms<=253402300799999),
 disposition TEXT NOT NULL DEFAULT 'review_required' CHECK(disposition='review_required'),
 UNIQUE(merchant_id,provider_reference),
 UNIQUE(merchant_id,client_id,attempt_id)
) STRICT;
CREATE TRIGGER company_dana_inbox_invoice_guard BEFORE INSERT ON company_dana_observation_inbox_fixture
BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM company_official_invoice_fixture i WHERE i.order_id=NEW.order_id
 AND i.user_id=NEW.user_id AND i.catalog_version=NEW.catalog_version
 AND i.amount_idr=NEW.amount_idr AND i.issued_ms=NEW.issued_ms AND i.expires_ms=NEW.expires_ms)
 THEN RAISE(ABORT,'official invoice mismatch') END;
END;
-- Exact replay is a no-op even if the second delivery occurs later.
-- A conflicting reference or attempt is never reassigned to another invoice.
CREATE TRIGGER company_dana_inbox_replay BEFORE INSERT ON company_dana_observation_inbox_fixture
WHEN EXISTS(SELECT 1 FROM company_dana_observation_inbox_fixture d
 WHERE d.order_id=NEW.order_id OR (d.merchant_id=NEW.merchant_id AND d.provider_reference=NEW.provider_reference)
 OR (d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id AND d.attempt_id=NEW.attempt_id))
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_observation_inbox_fixture d
 WHERE d.order_id=NEW.order_id AND d.user_id=NEW.user_id AND d.catalog_version=NEW.catalog_version
 AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id AND d.attempt_id=NEW.attempt_id
 AND d.provider_reference=NEW.provider_reference AND d.mode=NEW.mode AND d.amount_idr=NEW.amount_idr
 AND d.issued_ms=NEW.issued_ms AND d.expires_ms=NEW.expires_ms AND d.paid_ms=NEW.paid_ms
 AND d.completed_ms=NEW.completed_ms AND d.disposition=NEW.disposition AND NEW.received_ms>=d.received_ms)
 THEN RAISE(IGNORE) ELSE RAISE(ABORT,'DANA observation conflict') END;
END;
CREATE TRIGGER company_dana_inbox_no_update BEFORE UPDATE ON company_dana_observation_inbox_fixture
BEGIN SELECT RAISE(ABORT,'immutable DANA observation'); END;
CREATE TRIGGER company_dana_inbox_no_delete BEFORE DELETE ON company_dana_observation_inbox_fixture
BEGIN SELECT RAISE(ABORT,'retained DANA observation'); END;
