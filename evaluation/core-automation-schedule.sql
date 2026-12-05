-- Local F7 pilot only. No remote migration or external dispatch.
CREATE TABLE core_automation_schedules (
 user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, schedule_id TEXT NOT NULL,
 consent_version INTEGER NOT NULL CHECK(consent_version >= 1),
 consent_ref TEXT NOT NULL, interval_seconds INTEGER NOT NULL CHECK(interval_seconds BETWEEN 60 AND 2592000),
 next_due INTEGER NOT NULL CHECK(next_due >= 0), revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
 PRIMARY KEY(user_id,workspace_id,schedule_id),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);
-- Retain consent references to prevent reuse across schedule versions.
CREATE TABLE core_automation_consents (
 user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, schedule_id TEXT NOT NULL,
 consent_version INTEGER NOT NULL CHECK(consent_version BETWEEN 1 AND 9007199254740991),
 consent_ref TEXT NOT NULL, interval_seconds INTEGER NOT NULL CHECK(interval_seconds BETWEEN 60 AND 2592000),
 issued_at INTEGER NOT NULL CHECK(issued_at >= 0),
 first_due INTEGER NOT NULL CHECK(first_due > issued_at),
 expires_at INTEGER NOT NULL CHECK(expires_at > first_due AND expires_at - issued_at <= 2592000),
 PRIMARY KEY(user_id,workspace_id,schedule_id,consent_version),
 UNIQUE(user_id,consent_ref),
 FOREIGN KEY(user_id,workspace_id,schedule_id) REFERENCES core_automation_schedules(user_id,workspace_id,schedule_id) ON DELETE CASCADE
);
CREATE TABLE core_automation_occurrences (
 user_id TEXT NOT NULL, workspace_id TEXT NOT NULL, schedule_id TEXT NOT NULL,
 consent_version INTEGER NOT NULL, due_at INTEGER NOT NULL, task_id TEXT NOT NULL UNIQUE,
 PRIMARY KEY(user_id,workspace_id,schedule_id,consent_version,due_at),
 FOREIGN KEY(user_id,workspace_id,schedule_id,consent_version) REFERENCES core_automation_consents(user_id,workspace_id,schedule_id,consent_version) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE
);
-- Internal bounded tick uses a keyset cursor through active schedules.
CREATE INDEX core_automation_due_scan ON core_automation_schedules(next_due,user_id,workspace_id,schedule_id) WHERE revoked=0;
-- One internal scheduler checkpoint. Lease expiry allows recovery after crash.
CREATE TABLE core_automation_tick_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 generation INTEGER NOT NULL CHECK(generation BETWEEN 0 AND 9007199254740991),
 cursor_json TEXT CHECK(cursor_json IS NULL OR (json_valid(cursor_json) AND length(cursor_json)<=600)),
 lease_id TEXT,
 lease_until INTEGER,
 CHECK((lease_id IS NULL AND lease_until IS NULL) OR (lease_id IS NOT NULL AND lease_until IS NOT NULL AND lease_until>=0))
);
INSERT INTO core_automation_tick_state(id,generation) VALUES(1,0);
