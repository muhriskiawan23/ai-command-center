-- Offline synthetic execution only. Install after journal and approval schemas.
-- No production migration, arbitrary payload, provider access or external action.
CREATE TABLE core_agent_fixture_effects (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
 receipt_ref TEXT NOT NULL,
 effect_digest TEXT NOT NULL CHECK(length(effect_digest)=64 AND effect_digest NOT GLOB '*[^0-9a-f]*'),
 executed_at INTEGER NOT NULL CHECK(typeof(executed_at)='integer' AND executed_at>=0),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(user_id,workspace_id,task_id,receipt_ref),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);
