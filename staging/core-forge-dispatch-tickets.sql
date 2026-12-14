CREATE TABLE core_forge_dispatch_tickets (
  ticket_hash TEXT PRIMARY KEY CHECK(length(ticket_hash)=64 AND ticket_hash NOT GLOB '*[^0-9a-f]*'),
  session_ref TEXT NOT NULL UNIQUE,
  owner_token_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(user_id,workspace_id,task_id,run_id),
  FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_forge_draft_admissions(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE INDEX core_forge_dispatch_ticket_expiry ON core_forge_dispatch_tickets(expires_at);
