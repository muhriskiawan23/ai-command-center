-- Isolated synthetic billing only; never apply to remote or production.
-- Metadata binds one BOR Core task to the existing shared wallet/journal.
CREATE TABLE billing_core_task_policies (
 user_id TEXT NOT NULL REFERENCES users(id),workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,
 root_request_id TEXT NOT NULL,plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)='array' AND json_array_length(plan_json) BETWEEN 1 AND 64),
 max_cost_micro_usd INTEGER NOT NULL CHECK(typeof(max_cost_micro_usd)='integer' AND max_cost_micro_usd BETWEEN 1 AND 1000000000000),
 created_at INTEGER NOT NULL,deadline_at INTEGER NOT NULL CHECK(deadline_at>created_at AND deadline_at-created_at<=300000),
 PRIMARY KEY(user_id,workspace_id,task_id),UNIQUE(user_id,root_request_id)
);
CREATE TABLE billing_core_step_scopes (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,
 capability TEXT NOT NULL CHECK(capability IN ('chat','research','memory','automations','agent','forge','studio')),
 request_id TEXT NOT NULL,max_cost_micro_usd INTEGER NOT NULL CHECK(typeof(max_cost_micro_usd)='integer' AND max_cost_micro_usd BETWEEN 1 AND 1000000000000),
 PRIMARY KEY(user_id,workspace_id,task_id,step_id),UNIQUE(user_id,request_id),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES billing_core_task_policies(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,request_id) REFERENCES billing_journal_managed_requests(user_id,request_id)
);
CREATE TRIGGER billing_core_step_guard BEFORE INSERT ON billing_core_step_scopes
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_task_policies p
 JOIN billing_usage_reservations r ON r.user_id=NEW.user_id AND r.request_id=NEW.request_id
 JOIN billing_journal_managed_requests m ON m.user_id=r.user_id AND m.request_id=r.request_id
 JOIN json_each(p.plan_json) s
 WHERE p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id
 AND json_extract(s.value,'$.id')=NEW.step_id AND json_extract(s.value,'$.capability')=NEW.capability
 AND r.status='held' AND r.held_at>=p.created_at AND r.held_at<p.deadline_at
 AND r.max_tool_credits=0 AND r.input_rate_micro_usd<=1000000000 AND r.output_rate_micro_usd<=1000000000
 AND NEW.max_cost_micro_usd=(r.max_input_tokens*r.input_rate_micro_usd+r.max_output_tokens*r.output_rate_micro_usd+999999)/1000000
 AND p.max_cost_micro_usd>=NEW.max_cost_micro_usd+COALESCE((SELECT SUM(b.max_cost_micro_usd)
 FROM billing_core_step_scopes b WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id),0)
 AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.dependsOn') dep WHERE NOT EXISTS(
 SELECT 1 FROM billing_core_step_scopes b JOIN billing_provider_finalizations f USING(user_id,request_id)
 WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id AND b.step_id=dep.value AND f.resolution='measured'))
 ) THEN RAISE(ABORT,'synthetic_core_scope_or_budget_denied') END;
END;
CREATE TRIGGER billing_core_no_update_0 BEFORE UPDATE ON billing_core_task_policies BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
CREATE TRIGGER billing_core_no_delete_0 BEFORE DELETE ON billing_core_task_policies BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
CREATE TRIGGER billing_core_no_update_1 BEFORE UPDATE ON billing_core_step_scopes BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
CREATE TRIGGER billing_core_no_delete_1 BEFORE DELETE ON billing_core_step_scopes BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
CREATE TRIGGER billing_core_policy_no_replace BEFORE INSERT ON billing_core_task_policies
WHEN EXISTS(SELECT 1 FROM billing_core_task_policies p WHERE p.user_id=NEW.user_id AND
 ((p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id) OR p.root_request_id=NEW.root_request_id))
BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
CREATE TRIGGER billing_core_step_no_replace BEFORE INSERT ON billing_core_step_scopes
WHEN EXISTS(SELECT 1 FROM billing_core_step_scopes b WHERE b.user_id=NEW.user_id AND
 ((b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.step_id=NEW.step_id) OR b.request_id=NEW.request_id))
BEGIN SELECT RAISE(ABORT,'synthetic_core_append_only'); END;
