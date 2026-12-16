-- QA-only candidate: reject all duplicate binding inserts, including REPLACE.
-- Do not install in production until runtime retry/readback compatibility is tested.
CREATE TRIGGER core_agent_budget_binding_no_replace BEFORE INSERT ON core_agent_budget_bindings
WHEN EXISTS (SELECT 1 FROM core_agent_budget_bindings b WHERE b.operation_key=NEW.operation_key OR (b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id))
BEGIN SELECT RAISE(ABORT,'agent_budget_binding_immutable'); END;
