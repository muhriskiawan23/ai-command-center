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
