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

-- Persist measured settlement intent BEFORE touching the existing commercial ledger.
CREATE TABLE core_agent_commercial_settlement_intents(
 operation_key TEXT PRIMARY KEY REFERENCES core_agent_commercial_hold_pins(operation_key),
 response_id TEXT NOT NULL UNIQUE,
 receipt_id TEXT NOT NULL UNIQUE,
 evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64),
 actual_units INTEGER NOT NULL CHECK(actual_units BETWEEN 1 AND 2000000),
 final_ms INTEGER NOT NULL CHECK(final_ms>=0)
) STRICT;
CREATE TABLE core_agent_commercial_settlement_acks(
 operation_key TEXT PRIMARY KEY REFERENCES core_agent_commercial_settlement_intents(operation_key),
 outcome_digest TEXT NOT NULL CHECK(length(outcome_digest)=64)
) STRICT;
CREATE TRIGGER core_agent_commercial_settlement_intent_no_update BEFORE UPDATE ON core_agent_commercial_settlement_intents
BEGIN SELECT RAISE(ABORT,'commercial settlement intent immutable'); END;
CREATE TRIGGER core_agent_commercial_settlement_intent_no_delete BEFORE DELETE ON core_agent_commercial_settlement_intents
BEGIN SELECT RAISE(ABORT,'commercial settlement intent retained'); END;
CREATE TRIGGER core_agent_commercial_ack_no_update BEFORE UPDATE ON core_agent_commercial_settlement_acks
BEGIN SELECT RAISE(ABORT,'commercial settlement ack immutable'); END;
CREATE TRIGGER core_agent_commercial_ack_no_delete BEFORE DELETE ON core_agent_commercial_settlement_acks
BEGIN SELECT RAISE(ABORT,'commercial settlement ack retained'); END;

-- Prevent late intent admission after cancellation or a consumed approval.
-- This guard is local to the application DB; an already admitted intent
-- remains a recovery obligation even when a commercial write is in flight.
CREATE TRIGGER core_agent_commercial_intent_admission BEFORE INSERT ON core_agent_commercial_intents
WHEN NOT EXISTS(SELECT 1 FROM core_agent_commercial_intents i WHERE i.operation_key=NEW.operation_key)
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM core_task_budget_reservations r JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
   JOIN core_task_journals j USING(user_id,workspace_id,task_id)
   JOIN core_action_approvals a ON a.user_id=b.user_id AND a.workspace_id=b.workspace_id AND a.task_id=b.task_id AND a.approval_id=b.approval_id
  WHERE r.operation_key=NEW.operation_key AND b.operation_key=r.operation_key
   AND r.user_id=NEW.user_id AND r.workspace_id=NEW.workspace_id AND r.task_id=NEW.task_id
   AND b.proposal_digest=NEW.proposal_digest AND a.proposal_digest=b.proposal_digest
   AND a.consumed_at IS NULL AND a.issued_at<=NEW.created_ms AND a.expires_at>NEW.created_ms
   AND j.revision=r.expected_revision
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=r.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=r.operation_key)
 ) THEN RAISE(ABORT,'commercial intent admission unavailable') END;
END;

-- A cancelled task with a pinned commercial hold can record a durable
-- pre-start no-charge proof. Unknown or dispatched work is not eligible.
CREATE TABLE core_agent_commercial_cancel_intents(
 operation_key TEXT PRIMARY KEY REFERENCES core_agent_commercial_hold_pins(operation_key),
 cancellation_revision INTEGER NOT NULL CHECK(cancellation_revision BETWEEN 1 AND 511),
 cancellation_digest TEXT NOT NULL CHECK(length(cancellation_digest)=64),
 receipt_id TEXT NOT NULL UNIQUE,
 final_ms INTEGER NOT NULL CHECK(final_ms>=0)
) STRICT;
CREATE TABLE core_agent_commercial_cancel_acks(
 operation_key TEXT PRIMARY KEY REFERENCES core_agent_commercial_cancel_intents(operation_key),
 outcome_digest TEXT NOT NULL CHECK(length(outcome_digest)=64)
) STRICT;
CREATE TRIGGER core_agent_commercial_cancel_intent_no_update BEFORE UPDATE ON core_agent_commercial_cancel_intents
BEGIN SELECT RAISE(ABORT,'commercial cancellation intent immutable'); END;
CREATE TRIGGER core_agent_commercial_cancel_intent_no_delete BEFORE DELETE ON core_agent_commercial_cancel_intents
BEGIN SELECT RAISE(ABORT,'commercial cancellation intent retained'); END;
CREATE TRIGGER core_agent_commercial_cancel_ack_no_update BEFORE UPDATE ON core_agent_commercial_cancel_acks
BEGIN SELECT RAISE(ABORT,'commercial cancellation ack immutable'); END;
CREATE TRIGGER core_agent_commercial_cancel_ack_no_delete BEFORE DELETE ON core_agent_commercial_cancel_acks
BEGIN SELECT RAISE(ABORT,'commercial cancellation ack retained'); END;
