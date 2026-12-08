-- ISOLATED SYNTHETIC STAGING ONLY. Never apply to production.
-- One attempt per reservation; unknown outcomes cannot be overwritten.
CREATE TABLE billing_provider_dispatches (
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provider_kind TEXT NOT NULL CHECK(provider_kind IN ('openai-chat-completions','cloudflare-workers-ai')),
  model_id TEXT NOT NULL,
  rate_version TEXT NOT NULL,
  dispatched_at INTEGER NOT NULL CHECK(dispatched_at BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id,request_id) REFERENCES billing_usage_reservations(user_id,request_id)
);
CREATE TRIGGER billing_provider_dispatch_guard BEFORE INSERT ON billing_provider_dispatches
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_usage_reservations r
    WHERE r.user_id=NEW.user_id AND r.request_id=NEW.request_id AND r.status='held'
    AND r.model_id=NEW.model_id AND r.rate_version=NEW.rate_version
    AND r.max_tool_credits=0 AND NEW.dispatched_at>=r.held_at)
  THEN RAISE(ABORT,'synthetic_dispatch_binding_mismatch') END;
END;
CREATE TABLE billing_provider_outcomes (
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('measured','unknown','invalid_receipt')),
  input_tokens INTEGER,
  output_tokens INTEGER,
  estimated_cost_micro_usd TEXT,
  recorded_at INTEGER NOT NULL CHECK(recorded_at BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id,request_id) REFERENCES billing_provider_dispatches(user_id,request_id),
  CHECK((outcome='measured' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL
    AND typeof(input_tokens)='integer' AND typeof(output_tokens)='integer'
    AND input_tokens BETWEEN 0 AND 1000000000 AND output_tokens BETWEEN 0 AND 1000000000
    AND input_tokens+output_tokens>0 AND estimated_cost_micro_usd IS NOT NULL
    AND length(estimated_cost_micro_usd) BETWEEN 1 AND 32
    AND estimated_cost_micro_usd NOT GLOB '*[^0-9]*')
    OR (outcome IN ('unknown','invalid_receipt') AND input_tokens IS NULL
      AND output_tokens IS NULL AND estimated_cost_micro_usd IS NULL))
);
CREATE TRIGGER billing_provider_outcome_guard BEFORE INSERT ON billing_provider_outcomes
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_dispatches d
    JOIN billing_usage_reservations r ON r.user_id=d.user_id AND r.request_id=d.request_id
    WHERE d.user_id=NEW.user_id AND d.request_id=NEW.request_id
      AND NEW.recorded_at>=d.dispatched_at AND r.status='held')
  THEN RAISE(ABORT,'synthetic_outcome_binding_mismatch') END;
END;
CREATE TRIGGER billing_provider_dispatch_no_update BEFORE UPDATE ON billing_provider_dispatches
BEGIN SELECT RAISE(ABORT,'synthetic_journal_append_only'); END;
CREATE TRIGGER billing_provider_dispatch_no_delete BEFORE DELETE ON billing_provider_dispatches
BEGIN SELECT RAISE(ABORT,'synthetic_journal_append_only'); END;
CREATE TRIGGER billing_provider_outcome_no_update BEFORE UPDATE ON billing_provider_outcomes
BEGIN SELECT RAISE(ABORT,'synthetic_journal_append_only'); END;
CREATE TRIGGER billing_provider_outcome_no_delete BEFORE DELETE ON billing_provider_outcomes
BEGIN SELECT RAISE(ABORT,'synthetic_journal_append_only'); END;
