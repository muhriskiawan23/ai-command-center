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
 first_due INTEGER NOT NULL CHECK(first_due >= 0),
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
