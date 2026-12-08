-- Offline synthetic artifact outbox. Never apply to production or remote D1.
-- Only bounded fixture content. Persist before financial settlement, publish
-- only after measured settlement. Neither evidence nor digest authorizes live use.
CREATE TABLE billing_core_gateway_outbox (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,step_id TEXT NOT NULL,
 digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB)) BETWEEN 1 AND 4096),
 PRIMARY KEY(user_id,workspace_id,task_id,step_id),
 FOREIGN KEY(user_id,workspace_id,task_id,step_id) REFERENCES billing_core_gateway_bindings(user_id,workspace_id,task_id,step_id)
);
CREATE TRIGGER gateway_outbox_dispatch_guard BEFORE INSERT ON billing_core_gateway_outbox BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM billing_core_all_steps b
 WHERE b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id AND b.step_id=NEW.step_id
 AND b.resolution IS NULL AND (
 (b.modality='text' AND EXISTS(SELECT 1 FROM billing_provider_dispatches d WHERE d.user_id=b.user_id AND d.request_id=b.request_id))
 OR (b.modality<>'text' AND EXISTS(SELECT 1 FROM billing_typed_dispatches d WHERE d.user_id=b.user_id AND d.request_id=b.request_id))))
 THEN RAISE(ABORT,'gateway_outbox_dispatch_required') END;
END;
CREATE TRIGGER gateway_outbox_no_update BEFORE UPDATE ON billing_core_gateway_outbox BEGIN SELECT RAISE(ABORT,'gateway_outbox_append_only'); END;
CREATE TRIGGER gateway_outbox_no_delete BEFORE DELETE ON billing_core_gateway_outbox BEGIN SELECT RAISE(ABORT,'gateway_outbox_append_only'); END;
CREATE TRIGGER gateway_outbox_no_replace BEFORE INSERT ON billing_core_gateway_outbox
WHEN EXISTS(SELECT 1 FROM billing_core_gateway_outbox o WHERE o.user_id=NEW.user_id AND o.workspace_id=NEW.workspace_id AND o.task_id=NEW.task_id AND o.step_id=NEW.step_id)
BEGIN SELECT RAISE(ABORT,'gateway_outbox_append_only'); END;
-- Older already-published fixture artifacts remain readable. New publications
-- must match the immutable staged payload exactly.
CREATE TRIGGER gateway_publication_outbox_guard BEFORE INSERT ON billing_core_gateway_artifacts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_core_gateway_outbox o
 WHERE o.user_id=NEW.user_id AND o.workspace_id=NEW.workspace_id AND o.task_id=NEW.task_id AND o.step_id=NEW.step_id
 AND o.digest=NEW.digest AND o.payload_json=NEW.payload_json)
 THEN RAISE(ABORT,'gateway_outbox_evidence_required') END;
END;
