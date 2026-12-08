-- Local synthetic gateway only; never migrate production.
CREATE TABLE billing_core_gateway_policies (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,
 PRIMARY KEY(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES billing_core_mixed_policies(user_id,workspace_id,task_id)
);
CREATE TABLE billing_core_gateway_bindings (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,
 adapter_key TEXT NOT NULL,provider_kind TEXT NOT NULL,model_id TEXT NOT NULL,rate_version TEXT NOT NULL,
 modality TEXT NOT NULL CHECK(modality IN ('text','image','voice','embedding','tool','external')),
 quote_json TEXT NOT NULL CHECK(json_valid(quote_json) AND length(quote_json)<=4096),
 PRIMARY KEY(user_id,workspace_id,task_id,step_id),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES billing_core_gateway_policies(user_id,workspace_id,task_id)
);
CREATE TABLE billing_core_gateway_artifacts (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version=1),
 digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB)) BETWEEN 1 AND 4096),
 PRIMARY KEY(user_id,workspace_id,task_id,step_id),
 FOREIGN KEY(user_id,workspace_id,task_id,step_id) REFERENCES billing_core_gateway_bindings(user_id,workspace_id,task_id,step_id)
);
CREATE TRIGGER gateway_artifact_guard BEFORE INSERT ON billing_core_gateway_artifacts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_all_steps b WHERE
 b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.step_id=NEW.step_id
 AND b.resolution='measured' AND b.consistent=1)
 THEN RAISE(ABORT,'gateway_unsettled_artifact') END;
END;
CREATE TRIGGER gateway_dependency_guard_0 BEFORE INSERT ON billing_core_step_scopes
WHEN EXISTS(SELECT 1 FROM billing_core_gateway_policies p WHERE p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_gateway_bindings g
 JOIN billing_core_task_policies p USING(user_id,workspace_id,task_id)
 JOIN json_each(p.plan_json) s
 JOIN billing_usage_reservations a ON a.user_id=NEW.user_id AND a.request_id=NEW.request_id
 WHERE g.user_id=NEW.user_id AND g.workspace_id=NEW.workspace_id AND g.task_id=NEW.task_id AND g.step_id=NEW.step_id
 AND json_extract(s.value,'$.id')=NEW.step_id
 AND g.model_id=a.model_id AND g.rate_version=a.rate_version
 AND g.modality='text'
 AND a.max_input_tokens=json_extract(g.quote_json,'$.maxInputTokens')
 AND a.max_output_tokens=json_extract(g.quote_json,'$.maxOutputTokens')
 AND a.input_rate_micro_usd=json_extract(g.quote_json,'$.inputRate')
 AND a.output_rate_micro_usd=json_extract(g.quote_json,'$.outputRate')
 AND a.credit_value_micro_usd=json_extract(g.quote_json,'$.creditValue')
 AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.dependsOn') dep WHERE NOT EXISTS(
 SELECT 1 FROM billing_core_gateway_artifacts h WHERE h.user_id=g.user_id AND h.workspace_id=g.workspace_id AND h.task_id=g.task_id AND h.step_id=dep.value)))
 THEN RAISE(ABORT,'gateway_binding_or_artifact_denied') END;
END;
CREATE TRIGGER gateway_dependency_guard_1 BEFORE INSERT ON billing_core_typed_step_scopes
WHEN EXISTS(SELECT 1 FROM billing_core_gateway_policies p WHERE p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_gateway_bindings g
 JOIN billing_core_task_policies p USING(user_id,workspace_id,task_id)
 JOIN json_each(p.plan_json) s
 JOIN billing_typed_attempts a ON a.user_id=NEW.user_id AND a.request_id=NEW.request_id
 WHERE g.user_id=NEW.user_id AND g.workspace_id=NEW.workspace_id AND g.task_id=NEW.task_id AND g.step_id=NEW.step_id
 AND json_extract(s.value,'$.id')=NEW.step_id
 AND g.model_id=a.model_id AND g.rate_version=a.rate_version
 AND g.modality=a.modality AND g.provider_kind=a.provider_kind
 AND a.max_units=json_extract(g.quote_json,'$.maxUnits')
 AND a.rate_micro_usd=json_extract(g.quote_json,'$.rate')
 AND a.credit_value_micro_usd=json_extract(g.quote_json,'$.creditValue')
 AND NOT EXISTS(SELECT 1 FROM json_each(s.value,'$.dependsOn') dep WHERE NOT EXISTS(
 SELECT 1 FROM billing_core_gateway_artifacts h WHERE h.user_id=g.user_id AND h.workspace_id=g.workspace_id AND h.task_id=g.task_id AND h.step_id=dep.value)))
 THEN RAISE(ABORT,'gateway_binding_or_artifact_denied') END;
END;
CREATE TRIGGER gateway_text_provider_guard BEFORE INSERT ON billing_provider_budget_admissions
WHEN EXISTS(SELECT 1 FROM billing_core_step_scopes b JOIN billing_core_gateway_policies p USING(user_id,workspace_id,task_id)
 WHERE b.user_id=NEW.user_id AND b.request_id=NEW.request_id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_step_scopes b JOIN billing_core_gateway_bindings g USING(user_id,workspace_id,task_id,step_id)
 WHERE b.user_id=NEW.user_id AND b.request_id=NEW.request_id AND g.provider_kind=NEW.provider_kind)
 THEN RAISE(ABORT,'gateway_provider_denied') END;
END;
CREATE TRIGGER gateway_no_update_0 BEFORE UPDATE ON billing_core_gateway_policies BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_delete_0 BEFORE DELETE ON billing_core_gateway_policies BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_replace_0 BEFORE INSERT ON billing_core_gateway_policies WHEN EXISTS(SELECT 1 FROM billing_core_gateway_policies g WHERE g.user_id=NEW.user_id AND g.workspace_id=NEW.workspace_id AND g.task_id=NEW.task_id) BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_update_1 BEFORE UPDATE ON billing_core_gateway_bindings BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_delete_1 BEFORE DELETE ON billing_core_gateway_bindings BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_replace_1 BEFORE INSERT ON billing_core_gateway_bindings WHEN EXISTS(SELECT 1 FROM billing_core_gateway_bindings g WHERE g.user_id=NEW.user_id AND g.workspace_id=NEW.workspace_id AND g.task_id=NEW.task_id AND g.step_id=NEW.step_id) BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_update_2 BEFORE UPDATE ON billing_core_gateway_artifacts BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_delete_2 BEFORE DELETE ON billing_core_gateway_artifacts BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
CREATE TRIGGER gateway_no_replace_2 BEFORE INSERT ON billing_core_gateway_artifacts WHEN EXISTS(SELECT 1 FROM billing_core_gateway_artifacts g WHERE g.user_id=NEW.user_id AND g.workspace_id=NEW.workspace_id AND g.task_id=NEW.task_id AND g.step_id=NEW.step_id) BEGIN SELECT RAISE(ABORT,'gateway_append_only'); END;
