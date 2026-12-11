-- Pilot-only record. Install only with the isolated reservation and dispatch tables.
CREATE TABLE dana_pilot_paid_evidence (
  attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_pilot_dispatch_observation(attempt_id),
  provider_reference TEXT UNIQUE NOT NULL CHECK(length(provider_reference) BETWEEN 1 AND 64),
  amount_idr INTEGER NOT NULL CHECK(amount_idr BETWEEN 1 AND 50000),
  paid_ms INTEGER NOT NULL CHECK(paid_ms >= 0),
  recorded_ms INTEGER NOT NULL CHECK(recorded_ms >= paid_ms)
) STRICT;

CREATE TRIGGER dana_pilot_paid_guard BEFORE INSERT ON dana_pilot_paid_evidence BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM dana_pilot_paid_evidence
    WHERE attempt_id = NEW.attempt_id OR provider_reference = NEW.provider_reference
  ) THEN RAISE(ABORT, 'pilot payment evidence already recorded') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM dana_pilot_reservation AS r
    JOIN dana_pilot_dispatch AS d USING (attempt_id)
    JOIN dana_pilot_dispatch_observation AS o USING (attempt_id)
    WHERE r.attempt_id = NEW.attempt_id AND r.purpose = 'pilot_only' AND r.mode = 'hosted'
      AND o.outcome = 'reference_observed' AND o.provider_reference = NEW.provider_reference
      AND r.amount_idr = NEW.amount_idr AND NEW.paid_ms >= d.dispatched_ms
      AND NEW.paid_ms < r.reserved_ms + 900000 AND NEW.recorded_ms >= o.observed_ms
  ) THEN RAISE(ABORT, 'pilot payment evidence does not match dispatch') END;
END;

CREATE TRIGGER dana_pilot_paid_no_update BEFORE UPDATE ON dana_pilot_paid_evidence BEGIN
  SELECT RAISE(ABORT, 'immutable pilot payment evidence');
END;

CREATE TRIGGER dana_pilot_paid_no_delete BEFORE DELETE ON dana_pilot_paid_evidence BEGIN
  SELECT RAISE(ABORT, 'immutable pilot payment evidence');
END;
