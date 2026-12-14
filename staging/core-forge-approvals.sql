-- Scoped one-time approval records for the Forge staging D1 database.
CREATE TABLE core_action_approvals (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),
  consumed_at INTEGER CHECK(consumed_at>=issued_at AND consumed_at<expires_at),
  PRIMARY KEY(user_id,workspace_id,task_id,approval_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE
);
