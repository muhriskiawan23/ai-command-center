-- Offline F7 consent receipt prototype. Never apply to a remote database.
-- No raw session credentials or consent payloads are stored.
CREATE TABLE core_automation_consent_receipts (
 consent_ref TEXT PRIMARY KEY NOT NULL,
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 intent_digest TEXT NOT NULL CHECK(length(intent_digest)=64 AND intent_digest NOT GLOB '*[^0-9a-f]*'),
 issued_at INTEGER NOT NULL CHECK(issued_at>=0),
 expires_at INTEGER NOT NULL CHECK(expires_at>issued_at AND expires_at-issued_at<=60),
 consumed_at INTEGER CHECK(consumed_at>=issued_at AND consumed_at<expires_at),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);

-- One-shot explicit confirmation of a server-generated proposal, before a receipt exists.
CREATE TABLE core_automation_consent_proposals (
 consent_ref TEXT PRIMARY KEY NOT NULL,
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 intent_digest TEXT NOT NULL CHECK(length(intent_digest)=64 AND intent_digest NOT GLOB '*[^0-9a-f]*'),
 issued_at INTEGER NOT NULL CHECK(issued_at>=0),
 expires_at INTEGER NOT NULL CHECK(expires_at>issued_at AND expires_at-issued_at<=60),
 confirmed_at INTEGER CHECK(confirmed_at>=issued_at AND confirmed_at<expires_at),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);

-- Bound the scan of abandoned proposal records; confirmed consent is audit evidence.
CREATE INDEX core_automation_proposal_expiry ON core_automation_consent_proposals(expires_at,consent_ref) WHERE confirmed_at IS NULL;
