-- Offline SQLite prototype only; not a deployable D1 migration.
CREATE TABLE core_task_journals (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  plan_json TEXT NOT NULL CHECK(length(plan_json)<=65536),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 512),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE core_task_events (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 512),
  event_id TEXT NOT NULL,
  event_json TEXT NOT NULL CHECK(length(event_json)<=4096),
  PRIMARY KEY(user_id,workspace_id,task_id,revision),
  UNIQUE(user_id,workspace_id,task_id,event_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);

-- Offline draft admission is bound to the exact approved start and finish event.
-- Stores metadata only; raw runner messages and credentials are never persisted.
CREATE TABLE core_forge_draft_admissions (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  start_revision INTEGER NOT NULL,
  admission_json TEXT NOT NULL CHECK(length(admission_json)<=4096),
  finish_revision INTEGER CHECK(finish_revision>start_revision),
  receipt_ref TEXT,
  verified_head_sha TEXT CHECK(verified_head_sha IS NULL OR (length(verified_head_sha)=40 AND verified_head_sha NOT GLOB '*[^0-9a-f]*')),
  verified_pr_number INTEGER CHECK(verified_pr_number IS NULL OR verified_pr_number>0),
  evidence_digest TEXT CHECK(evidence_digest IS NULL OR (length(evidence_digest)=64 AND evidence_digest NOT GLOB '*[^0-9a-f]*')),
  evidence_observed_at INTEGER CHECK(evidence_observed_at IS NULL OR evidence_observed_at>=0),
  CHECK((verified_head_sha IS NULL AND evidence_digest IS NULL AND evidence_observed_at IS NULL) OR (verified_head_sha IS NOT NULL AND evidence_digest IS NOT NULL AND evidence_observed_at IS NOT NULL)),
  CHECK((finish_revision IS NULL AND receipt_ref IS NULL) OR (finish_revision IS NOT NULL AND receipt_ref IS NOT NULL)),
  CHECK((verified_head_sha IS NULL AND verified_pr_number IS NULL) OR (finish_revision IS NOT NULL AND verified_head_sha IS NOT NULL AND verified_pr_number IS NOT NULL)),
  PRIMARY KEY(user_id,workspace_id,task_id,run_id),
  UNIQUE(user_id,workspace_id,task_id,receipt_ref),
  FOREIGN KEY(user_id,workspace_id,task_id,start_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE,
  FOREIGN KEY(user_id,workspace_id,task_id,finish_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);

-- Offline registry-derived cost classification. No production migration.
CREATE TABLE core_task_budget_policies (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64),
  costs_json TEXT NOT NULL CHECK(length(costs_json)<=16384),
  policy_digest TEXT NOT NULL CHECK(length(policy_digest)=64),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
