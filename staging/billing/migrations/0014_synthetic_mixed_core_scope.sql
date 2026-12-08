-- Isolated synthetic staging only. Cross-modal task policy; same wallet and cost pools.
CREATE TABLE billing_core_mixed_policies (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,
 PRIMARY KEY(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES billing_core_task_policies(user_id,workspace_id,task_id)
);
CREATE TABLE billing_core_typed_step_scopes (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,
 capability TEXT NOT NULL CHECK(capability IN ('chat','research','memory','automations','agent','forge','studio')),
 request_id TEXT NOT NULL, max_cost_micro_usd INTEGER NOT NULL CHECK(typeof(max_cost_micro_usd)='integer' AND max_cost_micro_usd BETWEEN 1 AND 1000000000000),
 PRIMARY KEY(user_id,workspace_id,task_id,step_id),UNIQUE(user_id,request_id),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES billing_core_mixed_policies(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,request_id) REFERENCES billing_typed_attempts(user_id,request_id)
);
CREATE VIEW billing_core_all_steps AS
 SELECT b.*, 'text' AS modality,f.resolution,f.cost_micro_usd,f.billed_credits,
 CASE WHEN f.resolution='measured' AND r.status='settled' AND l.delta=-f.billed_credits AND l.created_at=f.finalized_at THEN 1
 WHEN f.resolution='undispatched_cancelled' AND r.status='released' AND l.id IS NULL THEN 1 ELSE 0 END AS consistent
 FROM billing_core_step_scopes b JOIN billing_usage_reservations r USING(user_id,request_id)
 LEFT JOIN billing_provider_finalizations f USING(user_id,request_id)
 LEFT JOIN billing_credit_ledger l ON l.user_id=b.user_id AND l.source_key=b.request_id AND l.event_type='usage'
 UNION ALL
 SELECT b.*,a.modality,f.resolution,f.cost_micro_usd,f.billed_credits,
 CASE WHEN f.resolution='measured' AND l.delta=-f.billed_credits AND l.created_at=f.finalized_at THEN 1
 WHEN f.resolution='undispatched_cancelled' AND l.id IS NULL THEN 1 ELSE 0 END
 FROM billing_core_typed_step_scopes b JOIN billing_typed_attempts a USING(user_id,request_id)
 LEFT JOIN billing_typed_finalizations f USING(user_id,request_id)
 LEFT JOIN billing_credit_ledger l ON l.user_id=b.user_id AND l.source_key=b.request_id AND l.event_type='usage';
DROP TRIGGER billing_core_step_guard;
CREATE TRIGGER billing_core_step_guard BEFORE INSERT ON billing_core_step_scopes
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_task_policies p
 JOIN billing_usage_reservations r ON r.user_id=NEW.user_id AND r.request_id=NEW.request_id
 JOIN billing_journal_managed_requests m ON m.user_id=r.user_id AND m.request_id=r.request_id
 JOIN json_each(p.plan_json) s
 WHERE p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id
 AND json_extract(s.value,'$.id')=NEW.step_id AND json_extract(s.value,'$.capability')=NEW.capability
 AND NOT EXISTS(SELECT 1 FROM billing_core_typed_step_scopes b WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.step_id=NEW.step_id)
 AND (NOT EXISTS(SELECT 1 FROM billing_core_mixed_policies v WHERE v.user_id=p.user_id AND v.workspace_id=p.workspace_id AND v.task_id=p.task_id)
 OR json_extract(s.value,'$.action')=NEW.capability||'.text' OR (NEW.capability='agent' AND json_extract(s.value,'$.action')='agent.retry'))
 AND r.status='held' AND r.held_at>=p.created_at AND r.held_at<p.deadline_at
 AND r.max_tool_credits=0 AND r.input_rate_micro_usd<=1000000000 AND r.output_rate_micro_usd<=1000000000
 AND NEW.max_cost_micro_usd=(r.max_input_tokens*r.input_rate_micro_usd+r.max_output_tokens*r.output_rate_micro_usd+999999)/1000000
 AND p.max_cost_micro_usd>=NEW.max_cost_micro_usd+COALESCE((SELECT SUM(b.max_cost_micro_usd)
 FROM billing_core_all_steps b WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id),0)
 AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.dependsOn') dep WHERE NOT EXISTS(
 SELECT 1 FROM billing_core_all_steps b
 WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id AND b.step_id=dep.value AND b.resolution='measured' AND b.consistent=1))
 ) THEN RAISE(ABORT,'synthetic_core_scope_or_budget_denied') END;
END;

CREATE TRIGGER billing_core_typed_step_guard BEFORE INSERT ON billing_core_typed_step_scopes BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_task_policies p
 JOIN billing_core_mixed_policies v USING(user_id,workspace_id,task_id)
 JOIN billing_typed_attempts a ON a.user_id=NEW.user_id AND a.request_id=NEW.request_id
 JOIN json_each(p.plan_json) s
 WHERE p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id
 AND json_extract(s.value,'$.id')=NEW.step_id AND json_extract(s.value,'$.capability')=NEW.capability
 AND json_extract(s.value,'$.action')=NEW.capability||'.'||a.modality
 AND a.admitted_at>=p.created_at AND a.admitted_at<p.deadline_at AND a.max_cost_micro_usd=NEW.max_cost_micro_usd
 AND NOT EXISTS(SELECT 1 FROM billing_typed_dispatches d WHERE d.user_id=a.user_id AND d.request_id=a.request_id)
 AND NOT EXISTS(SELECT 1 FROM billing_typed_finalizations f WHERE f.user_id=a.user_id AND f.request_id=a.request_id)
 AND NOT EXISTS(SELECT 1 FROM billing_core_step_scopes b WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.step_id=NEW.step_id)
 AND p.max_cost_micro_usd>=NEW.max_cost_micro_usd+COALESCE((SELECT SUM(b.max_cost_micro_usd)
 FROM billing_core_all_steps b WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id),0)
 AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.dependsOn') dep WHERE NOT EXISTS(
 SELECT 1 FROM billing_core_all_steps b WHERE b.user_id=p.user_id AND b.workspace_id=p.workspace_id AND b.task_id=p.task_id AND b.step_id=dep.value AND b.resolution='measured' AND b.consistent=1))
 ) THEN RAISE(ABORT,'synthetic_mixed_scope_or_budget_denied') END;
END;
CREATE TRIGGER billing_mixed_policy_guard BEFORE INSERT ON billing_core_mixed_policies
WHEN EXISTS(SELECT 1 FROM billing_core_all_steps b WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'synthetic_mixed_policy_already_started'); END;
CREATE TRIGGER mixed_no_update_0 BEFORE UPDATE ON billing_core_mixed_policies BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
CREATE TRIGGER mixed_no_delete_0 BEFORE DELETE ON billing_core_mixed_policies BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
CREATE TRIGGER mixed_no_replace_0 BEFORE INSERT ON billing_core_mixed_policies WHEN EXISTS(SELECT 1 FROM billing_core_mixed_policies x WHERE x.user_id=NEW.user_id AND (x.workspace_id=NEW.workspace_id AND x.task_id=NEW.task_id)) BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
CREATE TRIGGER mixed_no_update_1 BEFORE UPDATE ON billing_core_typed_step_scopes BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
CREATE TRIGGER mixed_no_delete_1 BEFORE DELETE ON billing_core_typed_step_scopes BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
CREATE TRIGGER mixed_no_replace_1 BEFORE INSERT ON billing_core_typed_step_scopes WHEN EXISTS(SELECT 1 FROM billing_core_typed_step_scopes x WHERE x.user_id=NEW.user_id AND ((x.workspace_id=NEW.workspace_id AND x.task_id=NEW.task_id AND x.step_id=NEW.step_id) OR x.request_id=NEW.request_id)) BEGIN SELECT RAISE(ABORT,'synthetic_mixed_append_only'); END;
