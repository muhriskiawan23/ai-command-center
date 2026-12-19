-- BOR Social Agent persistence candidate: offline SQLite/D1 contract proof only.
-- Never apply this file to production or add it to wrangler migrations without separate approval.
CREATE TABLE social_draft_consents (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  consent_id TEXT NOT NULL,
  consent_version INTEGER NOT NULL CHECK(consent_version BETWEEN 1 AND 1000000),
  session_ref TEXT NOT NULL CHECK(length(session_ref)=83),
  status TEXT NOT NULL CHECK(status IN ('active','revoked')),
  confirmed_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK((status='active' AND revoked_at IS NULL) OR (status='revoked' AND revoked_at IS NOT NULL)),
  PRIMARY KEY(user_id,workspace_id,consent_id),
  FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);
CREATE TABLE social_drafts (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  current_revision INTEGER NOT NULL CHECK(current_revision BETWEEN 0 AND 512),
  status TEXT NOT NULL CHECK(status='needs_owner_review'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  PRIMARY KEY(user_id,workspace_id,draft_id),
  FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);
CREATE TABLE social_draft_revisions (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 512),
  payload_json TEXT NOT NULL CHECK(length(payload_json)<=16000),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,workspace_id,draft_id,revision),
  FOREIGN KEY(user_id,workspace_id,draft_id) REFERENCES social_drafts(user_id,workspace_id,draft_id) ON DELETE CASCADE
);
CREATE TABLE social_draft_idempotency (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,workspace_id,idempotency_key),
  FOREIGN KEY(user_id,workspace_id,draft_id) REFERENCES social_drafts(user_id,workspace_id,draft_id) ON DELETE CASCADE
);
CREATE TABLE social_draft_audit (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  consent_id TEXT NOT NULL,
  consent_version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('consent_confirmed','consent_revoked','draft_revision_saved')),
  session_ref TEXT NOT NULL CHECK(length(session_ref)=83),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,workspace_id,event_id),
  FOREIGN KEY(user_id,workspace_id,consent_id) REFERENCES social_draft_consents(user_id,workspace_id,consent_id) ON DELETE CASCADE
);
CREATE INDEX social_drafts_expiry ON social_drafts(user_id,workspace_id,expires_at);
CREATE INDEX social_draft_revisions_history ON social_draft_revisions(user_id,workspace_id,draft_id,revision DESC);
