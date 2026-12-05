-- Offline additive schema rehearsal only. Not a registered D1 migration.
-- Must be applied transactionally and only after separate migration approval.
CREATE TABLE core_automation_retention_cursor (
 id INTEGER PRIMARY KEY CHECK(id=1), expires_at INTEGER, consent_ref TEXT,
 CHECK((expires_at IS NULL AND consent_ref IS NULL) OR
 (expires_at IS NOT NULL AND expires_at>=0 AND consent_ref IS NOT NULL))
);
INSERT INTO core_automation_retention_cursor(id) VALUES(1);
