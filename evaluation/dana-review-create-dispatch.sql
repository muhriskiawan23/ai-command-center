-- Fresh isolated review schema only. Apply after dana-unpaid-closure and metering schemas.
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
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_create_observation o JOIN dana_review_create_dispatch d ON d.invoice_id=o.invoice_id WHERE o.invoice_id=NEW.invoice_id AND o.provider_reference=NEW.provider_reference AND d.owner_id=NEW.owner_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id) AND NOT EXISTS(SELECT 1 FROM dana_review_create_recovery r JOIN dana_review_create_dispatch d ON d.invoice_id=r.invoice_id WHERE r.invoice_id=NEW.invoice_id AND r.provider_reference=NEW.provider_reference AND d.owner_id=NEW.owner_id AND d.merchant_id=NEW.merchant_id AND d.client_id=NEW.client_id) THEN RAISE(ABORT,'create observation required') END;
END;
CREATE TRIGGER dana_review_create_dispatch_no_update BEFORE UPDATE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_dispatch_no_delete BEFORE DELETE ON dana_review_create_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_review_create_observation_no_update BEFORE UPDATE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
CREATE TRIGGER dana_review_create_observation_no_delete BEFORE DELETE ON dana_review_create_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;

-- Only invoices created AFTER installation of the dispatch fence qualify as
-- never dispatched. Do not reinterpret historical unbound orders as unsent.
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
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_settlement s ON s.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.issued_ms AND s.sku='basic' AND NEW.sku='pro') THEN RAISE(ABORT,'cross plan') END;
END;

-- Distinct provider lookup evidence; never forge a create-response artifact digest.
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

-- Automatic callback-before-create-response recovery shares the existing
-- dispatch identity and has one initial attempt plus at most five retries.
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
