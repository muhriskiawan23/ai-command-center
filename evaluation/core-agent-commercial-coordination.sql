-- Offline two-database coordination metadata only; no new customer ledger.
-- Retain intent even if the application task is deleted: unresolved holds need review.
CREATE TABLE core_agent_commercial_intents(
 operation_key TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 request_id TEXT NOT NULL UNIQUE,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64),
 quote_digest TEXT NOT NULL CHECK(length(quote_digest)=64),
 created_ms INTEGER NOT NULL CHECK(created_ms>=0)
) STRICT;
CREATE TABLE core_agent_commercial_hold_pins(
 operation_key TEXT PRIMARY KEY REFERENCES core_agent_commercial_intents(operation_key),
 invoice_id TEXT NOT NULL,
 hold_digest TEXT NOT NULL CHECK(length(hold_digest)=64)
) STRICT;
CREATE TRIGGER core_agent_commercial_intent_no_update BEFORE UPDATE ON core_agent_commercial_intents
BEGIN SELECT RAISE(ABORT,'commercial intent immutable'); END;
CREATE TRIGGER core_agent_commercial_intent_no_delete BEFORE DELETE ON core_agent_commercial_intents
BEGIN SELECT RAISE(ABORT,'commercial intent retained'); END;
CREATE TRIGGER core_agent_commercial_pin_no_update BEFORE UPDATE ON core_agent_commercial_hold_pins
BEGIN SELECT RAISE(ABORT,'commercial pin immutable'); END;
CREATE TRIGGER core_agent_commercial_pin_no_delete BEFORE DELETE ON core_agent_commercial_hold_pins
BEGIN SELECT RAISE(ABORT,'commercial pin retained'); END;
