-- Offline candidate: prevent replacement of dispatch claims and response identity.
-- Ordinary guarded lifecycle UPDATEs on claims remain supported.
CREATE TRIGGER core_agent_external_claim_no_replace BEFORE INSERT ON core_agent_external_claims
WHEN EXISTS (SELECT 1 FROM core_agent_external_claims c
 WHERE c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id
 AND (c.run_id=NEW.run_id OR c.receipt_ref=NEW.receipt_ref))
BEGIN SELECT RAISE(ABORT,'agent_external_claim_immutable'); END;
CREATE TRIGGER core_agent_response_pin_no_replace BEFORE INSERT ON core_agent_response_pins
WHEN EXISTS (SELECT 1 FROM core_agent_response_pins p
 WHERE (p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id AND p.run_id=NEW.run_id)
 OR p.response_id=NEW.response_id OR p.correlation=NEW.correlation)
BEGIN SELECT RAISE(ABORT,'agent_response_pin_immutable'); END;
