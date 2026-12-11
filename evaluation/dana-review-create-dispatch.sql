-- Fresh isolated review schema only. Apply after dana-production-invoice.sql.
-- Durable create-order dispatch, not a commercial payment migration.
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
-- Existing test-only bind helper cannot bypass the claim/observation boundary
-- once this schema is installed. Never use this schema on a legacy customer DB.
CREATE TRIGGER dana_review_create_bind_fence BEFORE UPDATE ON dana_review_invoice WHEN NEW.provider_reference IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_create_observation o JOIN dana_review_create_dispatch d ON d.invoice_id=o.invoice_id WHERE o.invoice_id=NEW.invoice_id AND o.provider_reference=NEW.provider_reference AND d.owner_id=NEW.owner_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id) THEN RAISE(ABORT,'create observation required') END;
END;
CREATE TRIGGER dana_review_create_dispatch_no_update BEFORE UPDATE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_dispatch_no_delete BEFORE DELETE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_observation_no_update BEFORE UPDATE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
CREATE TRIGGER dana_review_create_observation_no_delete BEFORE DELETE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
