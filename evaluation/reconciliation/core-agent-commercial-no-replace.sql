-- QA-only anti-REPLACE guards; retain first write and require existing caller readback.
CREATE TRIGGER core_agent_commercial_intents_no_replace BEFORE INSERT ON core_agent_commercial_intents
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_intents x WHERE x.operation_key=NEW.operation_key OR x.request_id=NEW.request_id)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_commercial_hold_pins_no_replace BEFORE INSERT ON core_agent_commercial_hold_pins
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_hold_pins x WHERE x.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_commercial_settlement_intents_no_replace BEFORE INSERT ON core_agent_commercial_settlement_intents
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents x WHERE x.operation_key=NEW.operation_key OR x.response_id=NEW.response_id OR x.receipt_id=NEW.receipt_id)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_commercial_settlement_acks_no_replace BEFORE INSERT ON core_agent_commercial_settlement_acks
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_settlement_acks x WHERE x.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_commercial_cancel_intents_no_replace BEFORE INSERT ON core_agent_commercial_cancel_intents
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_cancel_intents x WHERE x.operation_key=NEW.operation_key OR x.receipt_id=NEW.receipt_id)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_commercial_cancel_acks_no_replace BEFORE INSERT ON core_agent_commercial_cancel_acks
WHEN EXISTS(SELECT 1 FROM core_agent_commercial_cancel_acks x WHERE x.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(IGNORE); END;
