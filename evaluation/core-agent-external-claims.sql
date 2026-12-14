-- Offline adapter rehearsal. This is not a production migration.
-- A claimed run is never retried, including when acceptance is unknown.
CREATE TABLE core_agent_external_claims (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
 adapter_id TEXT NOT NULL,
 receipt_ref TEXT NOT NULL,
 claimed_at INTEGER NOT NULL CHECK(typeof(claimed_at)='integer' AND claimed_at>=0),
 acceptance_digest TEXT CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 accepted_at INTEGER CHECK(accepted_at IS NULL OR (typeof(accepted_at)='integer' AND accepted_at>=claimed_at)),
 observation_digest TEXT CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^0-9a-f]*'),
 observed_acceptance_digest TEXT CHECK(length(observed_acceptance_digest)=64 AND observed_acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 CHECK((acceptance_digest IS NULL AND accepted_at IS NULL) OR (acceptance_digest IS NOT NULL AND accepted_at IS NOT NULL)),
 CHECK((observation_digest IS NULL AND observed_acceptance_digest IS NULL) OR
  (observation_digest IS NOT NULL AND observed_acceptance_digest IS NOT NULL AND acceptance_digest IS NOT NULL AND observed_acceptance_digest=acceptance_digest)),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(user_id,workspace_id,task_id,receipt_ref),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
