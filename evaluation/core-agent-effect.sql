-- Offline evaluation only. Install after journal and approval schemas.
-- Observations are metadata, not dispatch or finalization authority.
CREATE TABLE core_agent_effect_observations (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 approval_id TEXT NOT NULL,
 observed_revision INTEGER NOT NULL CHECK(observed_revision BETWEEN 1 AND 512),
 receipt_ref TEXT NOT NULL,
 binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
 effect_digest TEXT NOT NULL CHECK(length(effect_digest)=64 AND effect_digest NOT GLOB '*[^0-9a-f]*'),
 observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at>=0),
 observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^0-9a-f]*'),
 finalized_revision INTEGER CHECK(finalized_revision=observed_revision+1),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(user_id,workspace_id,task_id,receipt_ref),
 FOREIGN KEY(user_id,workspace_id,task_id,approval_id) REFERENCES core_action_approvals(user_id,workspace_id,task_id,approval_id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id,observed_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id,finalized_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);
