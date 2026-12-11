-- Additive isolated QA journal. No network or commercial payment authority.
CREATE TABLE dana_pilot_dispatch (
 attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_pilot_reservation(attempt_id),
 external_id TEXT UNIQUE NOT NULL CHECK(length(external_id) BETWEEN 1 AND 36),
 request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
 dispatched_ms INTEGER NOT NULL CHECK(dispatched_ms>=0)
) STRICT;
CREATE TRIGGER dana_pilot_dispatch_guard BEFORE INSERT ON dana_pilot_dispatch BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_pilot_dispatch WHERE attempt_id=NEW.attempt_id OR external_id=NEW.external_id) THEN RAISE(ABORT,'pilot already dispatched') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_pilot_reservation r WHERE r.attempt_id=NEW.attempt_id AND NEW.dispatched_ms>=r.reserved_ms AND NEW.dispatched_ms<r.reserved_ms+900000) THEN RAISE(ABORT,'pilot reservation invalid or expired') END;
END;
CREATE TRIGGER dana_pilot_dispatch_no_update BEFORE UPDATE ON dana_pilot_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
CREATE TRIGGER dana_pilot_dispatch_no_delete BEFORE DELETE ON dana_pilot_dispatch BEGIN SELECT RAISE(ABORT,'immutable dispatch'); END;
-- A missing observation means the outcome is unknown, not safe to resend.
CREATE TABLE dana_pilot_dispatch_observation (
 attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_pilot_dispatch(attempt_id),
 outcome TEXT NOT NULL CHECK(outcome IN ('reference_observed','uncertain')),
 provider_reference TEXT UNIQUE CHECK(provider_reference IS NULL OR length(provider_reference) BETWEEN 1 AND 64),
 observed_ms INTEGER NOT NULL CHECK(observed_ms>=0),
 CHECK((outcome='reference_observed' AND provider_reference IS NOT NULL) OR (outcome='uncertain' AND provider_reference IS NULL))
) STRICT;
CREATE TRIGGER dana_pilot_observation_guard BEFORE INSERT ON dana_pilot_dispatch_observation BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_pilot_dispatch_observation WHERE attempt_id=NEW.attempt_id OR (NEW.provider_reference IS NOT NULL AND provider_reference=NEW.provider_reference)) THEN RAISE(ABORT,'observation already recorded') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_pilot_dispatch d WHERE d.attempt_id=NEW.attempt_id AND NEW.observed_ms>=d.dispatched_ms) THEN RAISE(ABORT,'dispatch evidence missing') END;
END;
CREATE TRIGGER dana_pilot_observation_no_update BEFORE UPDATE ON dana_pilot_dispatch_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
CREATE TRIGGER dana_pilot_observation_no_delete BEFORE DELETE ON dana_pilot_dispatch_observation BEGIN SELECT RAISE(ABORT,'immutable observation'); END;
