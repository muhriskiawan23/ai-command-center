-- REVIEW CANDIDATE ONLY. Do not apply to production. No existing row mutations.
-- Exact additive Agent metadata DDL derived from existing offline fixtures.

-- Source: evaluation/core-task-journal.sql blob 425009cd5e1a63582d0cc601fef549e0c4e7c414
CREATE TABLE core_task_budget_policies (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64),
  costs_json TEXT NOT NULL CHECK(length(costs_json)<=16384),
  policy_digest TEXT NOT NULL CHECK(length(policy_digest)=64),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);


-- Source: evaluation/core-task-budget-reservation.sql blob dcc98190425c58f6051466e5338ba6d24769f1dc
-- Offline evaluation only; never install as a production migration.
-- Binding metadata, not a second money ledger. Hold one reservation per task
-- until explicit settlement/recovery semantics have been reviewed.
CREATE TABLE core_task_budget_reservations (
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  expected_revision INTEGER NOT NULL CHECK(expected_revision BETWEEN 0 AND 510),
  operation_key TEXT NOT NULL UNIQUE,
  binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64),
  day TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider='openai'),
  model_id TEXT NOT NULL,
  reserved_micro_usd INTEGER NOT NULL CHECK(typeof(reserved_micro_usd)='integer' AND reserved_micro_usd BETWEEN 1 AND 9007199254740991),
  receipt_marker TEXT NOT NULL UNIQUE,
  rate_version TEXT NOT NULL,
  pricing_digest TEXT NOT NULL CHECK(length(pricing_digest)=64),
  PRIMARY KEY(user_id,workspace_id,task_id),
  FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);

-- Supports the guarded historical cleanup lookup; offline candidate only.
CREATE INDEX core_task_budget_reservations_day ON core_task_budget_reservations(day);

-- Exact account counter pin, separate from the hashed reservation row.
-- Only the trusted atomic reservation writer may insert a new pin. Legacy
-- reservations without one deliberately retain the whole account namespace.
CREATE TABLE core_task_budget_account_pins (
  operation_key TEXT PRIMARY KEY NOT NULL REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
  account_subject TEXT NOT NULL CHECK(typeof(account_subject)='text'
    AND substr(account_subject,1,length('provider:openai:backup:text:global:micro-usd:pool:user:account:'))='provider:openai:backup:text:global:micro-usd:pool:user:account:'
    AND length(substr(account_subject,length('provider:openai:backup:text:global:micro-usd:pool:user:account:')+1))=64
    AND substr(account_subject,length('provider:openai:backup:text:global:micro-usd:pool:user:account:')+1) NOT GLOB '*[^0-9a-f]*')
);
CREATE INDEX core_task_budget_account_pins_subject ON core_task_budget_account_pins(account_subject);
CREATE TRIGGER core_budget_account_pin_insert BEFORE INSERT ON core_task_budget_account_pins
WHEN EXISTS (SELECT 1 FROM core_task_budget_account_pins p WHERE p.operation_key=NEW.operation_key)
BEGIN SELECT RAISE(ABORT,'budget_account_pin_immutable'); END;
CREATE TRIGGER core_budget_account_pin_update BEFORE UPDATE ON core_task_budget_account_pins
BEGIN SELECT RAISE(ABORT,'budget_account_pin_immutable'); END;
CREATE TRIGGER core_budget_account_pin_delete BEFORE DELETE ON core_task_budget_account_pins
WHEN EXISTS (SELECT 1 FROM core_task_budget_reservations r WHERE r.operation_key=OLD.operation_key)
BEGIN SELECT RAISE(ABORT,'budget_account_pin_immutable'); END;

-- Verified usage metadata only; no second debit and no raw provider response.
CREATE TABLE core_task_budget_settlements (
  operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
  provider_request_digest TEXT NOT NULL UNIQUE CHECK(length(provider_request_digest)=64),
  actual_micro_usd INTEGER NOT NULL CHECK(typeof(actual_micro_usd)='integer' AND actual_micro_usd BETWEEN 1 AND 9007199254740991),
  evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64)
);

-- Minimal replay guard survives task deletion. Offline only: retention and
-- expiry must be reviewed against the provider evidence acceptance window.
CREATE TABLE core_task_budget_response_guard (
  provider_request_digest TEXT PRIMARY KEY CHECK(length(provider_request_digest)=64),
  reservation_day TEXT NOT NULL
);

-- Local completion evidence; no provider response body or external action.
CREATE TABLE core_task_budget_completions (
  operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  finish_revision INTEGER NOT NULL CHECK(finish_revision BETWEEN 2 AND 512),
  outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','uncertain')),
  evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64)
);

-- Proof of a local pre-start cancellation, separate from measured usage.
-- Apply this additive statement when opening a previously created fixture.
CREATE TABLE IF NOT EXISTS core_task_budget_cancellation_releases (
  operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
  cancellation_revision INTEGER NOT NULL CHECK(cancellation_revision BETWEEN 1 AND 511),
  evidence_digest TEXT NOT NULL CHECK(length(evidence_digest)=64)
);


-- Source: evaluation/core-agent-budget-bindings.sql blob 5707f788ad8a079c14b8374e6fc0f0ce138d9b00
-- Offline metadata linking an approved Agent proposal to the existing
-- OpenAI reservation and its independently configured token bounds.
-- This is NOT a second balance, payment ledger, or production migration.
CREATE TABLE core_agent_budget_bindings (
 operation_key TEXT PRIMARY KEY REFERENCES core_task_budget_reservations(operation_key) ON DELETE CASCADE,
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 approval_id TEXT NOT NULL,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
 input_bound INTEGER NOT NULL CHECK(typeof(input_bound)='integer' AND input_bound BETWEEN 1 AND 9007199254740991),
 output_bound INTEGER NOT NULL CHECK(typeof(output_bound)='integer' AND output_bound BETWEEN 0 AND 9007199254740991),
 UNIQUE(user_id,workspace_id,task_id),
 FOREIGN KEY(user_id,workspace_id,task_id,approval_id) REFERENCES core_action_approvals(user_id,workspace_id,task_id,approval_id) ON DELETE CASCADE
);
CREATE TRIGGER core_agent_budget_binding_immutable BEFORE UPDATE ON core_agent_budget_bindings
BEGIN SELECT RAISE(ABORT,'agent_budget_binding_immutable'); END;


-- Source: evaluation/reconciliation/core-agent-budget-binding-no-replace.sql blob c11ef1839ab2102eeb5d054177c167c2173c7a9c
-- QA-only candidate: reject all duplicate binding inserts, including REPLACE.
-- Do not install in production until runtime retry/readback compatibility is tested.
CREATE TRIGGER core_agent_budget_binding_no_replace BEFORE INSERT ON core_agent_budget_bindings
WHEN EXISTS (SELECT 1 FROM core_agent_budget_bindings b WHERE b.operation_key=NEW.operation_key OR (b.user_id=NEW.user_id AND b.workspace_id=NEW.workspace_id AND b.task_id=NEW.task_id))
BEGIN SELECT RAISE(ABORT,'agent_budget_binding_immutable'); END;


-- Source: evaluation/core-agent-effect.sql blob 9865d852b537a18bcb0fb2fa119b121a52791597
-- Offline evaluation only. Install after journal and approval schemas.
-- Observations are metadata, not dispatch or finalization authority.
CREATE TABLE core_agent_effect_observations (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 approval_id TEXT NOT NULL,
 observed_revision INTEGER NOT NULL CHECK(observed_revision BETWEEN 1 AND 512),
 receipt_ref TEXT NOT NULL,
 binding_digest TEXT NOT NULL CHECK(length(binding_digest)=64 AND binding_digest NOT GLOB '*[^0-9a-f]*'),
 effect_digest TEXT NOT NULL CHECK(length(effect_digest)=64 AND effect_digest NOT GLOB '*[^0-9a-f]*'),
 observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at>=0),
 observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^0-9a-f]*'),
 finalized_revision INTEGER CHECK(finalized_revision=observed_revision+1),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(user_id,workspace_id,task_id,receipt_ref),
 FOREIGN KEY(user_id,workspace_id,task_id,approval_id) REFERENCES core_action_approvals(user_id,workspace_id,task_id,approval_id) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id,observed_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE,
 FOREIGN KEY(user_id,workspace_id,task_id,finalized_revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE
);


-- Source: evaluation/core-agent-external-claims.sql blob 456b6863ffee4b8e355b9ad079d8da36eed3336f
-- Offline adapter rehearsal. This is not a production migration.
-- A claimed run is never retried, including when acceptance is unknown.
CREATE TABLE core_agent_external_claims (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),
 adapter_id TEXT NOT NULL,
 receipt_ref TEXT NOT NULL,
 claimed_at INTEGER NOT NULL CHECK(typeof(claimed_at)='integer' AND claimed_at>=0),
 acceptance_digest TEXT CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 accepted_at INTEGER CHECK(accepted_at IS NULL OR (typeof(accepted_at)='integer' AND accepted_at>=claimed_at)),
 observation_digest TEXT CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^0-9a-f]*'),
 observed_acceptance_digest TEXT CHECK(length(observed_acceptance_digest)=64 AND observed_acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 CHECK((acceptance_digest IS NULL AND accepted_at IS NULL) OR (acceptance_digest IS NOT NULL AND accepted_at IS NOT NULL)),
 CHECK((observation_digest IS NULL AND observed_acceptance_digest IS NULL) OR
  (observation_digest IS NOT NULL AND observed_acceptance_digest IS NOT NULL AND acceptance_digest IS NOT NULL AND observed_acceptance_digest=acceptance_digest)),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 UNIQUE(user_id,workspace_id,task_id,receipt_ref),
 FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE
);


-- Source: evaluation/core-agent-response-pins.sql blob 990181c959d88a417bc71cd94f5d255ebd7819eb
-- Offline fixture. Provider response identity, not a financial receipt.
CREATE TABLE core_agent_response_pins (
 user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 project_ref TEXT NOT NULL,model_id TEXT NOT NULL,
 response_id TEXT NOT NULL UNIQUE CHECK(length(response_id) BETWEEN 6 AND 255 AND substr(response_id,1,5)='resp_' AND substr(response_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
 correlation TEXT NOT NULL UNIQUE CHECK(length(correlation)=64 AND correlation NOT GLOB '*[^0-9a-f]*'),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
 acceptance_digest TEXT NOT NULL CHECK(length(acceptance_digest)=64 AND acceptance_digest NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(user_id,workspace_id,task_id,run_id),
 FOREIGN KEY(user_id,workspace_id,task_id,run_id) REFERENCES core_agent_external_claims(user_id,workspace_id,task_id,run_id) ON DELETE CASCADE
);
CREATE TRIGGER core_agent_response_pin_guard BEFORE INSERT ON core_agent_response_pins
WHEN NOT EXISTS(
 SELECT 1 FROM core_agent_external_claims c
 JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
 JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
 WHERE c.user_id=NEW.user_id AND c.workspace_id=NEW.workspace_id AND c.task_id=NEW.task_id AND c.run_id=NEW.run_id
 AND c.accepted_at IS NOT NULL AND c.acceptance_digest=NEW.acceptance_digest
 AND b.proposal_digest=c.proposal_digest AND b.operation_key=r.operation_key AND r.provider='openai' AND r.model_id=NEW.model_id
)
BEGIN SELECT RAISE(ABORT,'agent_response_pin_mismatch'); END;
CREATE TRIGGER core_agent_response_pin_immutable BEFORE UPDATE ON core_agent_response_pins
BEGIN SELECT RAISE(ABORT,'agent_response_pin_immutable'); END;


-- Source: evaluation/core-agent-commercial-coordination.sql blob 6f84df5d9b1527a77ce729e59c9d8da4ad0bc546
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


-- Reject conflicting replacement even when SQLite recursive_triggers is OFF.
-- An exact duplicate is a no-op for the existing idempotent recovery writers.
CREATE TRIGGER core_agent_commercial_intents_no_replace BEFORE INSERT ON core_agent_commercial_intents
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_intents r WHERE r.operation_key=NEW.operation_key OR r.request_id=NEW.request_id)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_intents r WHERE (r.operation_key=NEW.operation_key OR r.request_id=NEW.request_id) AND NOT (r.operation_key IS NEW.operation_key AND r.user_id IS NEW.user_id AND r.workspace_id IS NEW.workspace_id AND r.task_id IS NEW.task_id AND r.run_id IS NEW.run_id AND r.request_id IS NEW.request_id AND r.proposal_digest IS NEW.proposal_digest AND r.quote_digest IS NEW.quote_digest AND r.created_ms IS NEW.created_ms)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_commercial_hold_pins_no_replace BEFORE INSERT ON core_agent_commercial_hold_pins
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_hold_pins r WHERE r.operation_key=NEW.operation_key)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_hold_pins r WHERE (r.operation_key=NEW.operation_key) AND NOT (r.operation_key IS NEW.operation_key AND r.invoice_id IS NEW.invoice_id AND r.hold_digest IS NEW.hold_digest)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_commercial_settlement_intents_no_replace BEFORE INSERT ON core_agent_commercial_settlement_intents
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_settlement_intents r WHERE r.operation_key=NEW.operation_key OR r.response_id=NEW.response_id OR r.receipt_id=NEW.receipt_id)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_settlement_intents r WHERE (r.operation_key=NEW.operation_key OR r.response_id=NEW.response_id OR r.receipt_id=NEW.receipt_id) AND NOT (r.operation_key IS NEW.operation_key AND r.response_id IS NEW.response_id AND r.receipt_id IS NEW.receipt_id AND r.evidence_digest IS NEW.evidence_digest AND r.actual_units IS NEW.actual_units AND r.final_ms IS NEW.final_ms)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_commercial_settlement_acks_no_replace BEFORE INSERT ON core_agent_commercial_settlement_acks
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_settlement_acks r WHERE r.operation_key=NEW.operation_key)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_settlement_acks r WHERE (r.operation_key=NEW.operation_key) AND NOT (r.operation_key IS NEW.operation_key AND r.outcome_digest IS NEW.outcome_digest)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_commercial_cancel_intents_no_replace BEFORE INSERT ON core_agent_commercial_cancel_intents
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_cancel_intents r WHERE r.operation_key=NEW.operation_key OR r.receipt_id=NEW.receipt_id)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_cancel_intents r WHERE (r.operation_key=NEW.operation_key OR r.receipt_id=NEW.receipt_id) AND NOT (r.operation_key IS NEW.operation_key AND r.cancellation_revision IS NEW.cancellation_revision AND r.cancellation_digest IS NEW.cancellation_digest AND r.receipt_id IS NEW.receipt_id AND r.final_ms IS NEW.final_ms)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_commercial_cancel_acks_no_replace BEFORE INSERT ON core_agent_commercial_cancel_acks
WHEN EXISTS (SELECT 1 FROM core_agent_commercial_cancel_acks r WHERE r.operation_key=NEW.operation_key)
BEGIN
 SELECT CASE WHEN EXISTS (SELECT 1 FROM core_agent_commercial_cancel_acks r WHERE (r.operation_key=NEW.operation_key) AND NOT (r.operation_key IS NEW.operation_key AND r.outcome_digest IS NEW.outcome_digest)) THEN RAISE(ABORT,'commercial evidence immutable') END;
 SELECT RAISE(IGNORE);
END;
CREATE TRIGGER core_agent_response_pin_no_replace BEFORE INSERT ON core_agent_response_pins
WHEN EXISTS (SELECT 1 FROM core_agent_response_pins p WHERE (p.user_id=NEW.user_id AND p.workspace_id=NEW.workspace_id AND p.task_id=NEW.task_id AND p.run_id=NEW.run_id) OR p.response_id=NEW.response_id OR p.correlation=NEW.correlation)
BEGIN SELECT RAISE(ABORT,'agent_response_pin_immutable'); END;
