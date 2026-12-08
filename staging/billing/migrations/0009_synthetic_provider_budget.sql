-- ISOLATED SYNTHETIC STAGING ONLY. Never apply remotely without approval.
-- Conservative admission ledger: all admitted maximum costs remain counted,
-- including settled calls, until separate reviewed reconciliation is available.
CREATE TABLE billing_provider_daily_limits (
  utc_day INTEGER NOT NULL CHECK(typeof(utc_day)='integer' AND utc_day BETWEEN 0 AND 104249991),
  scope TEXT NOT NULL CHECK(scope IN ('global','openai-chat-completions','cloudflare-workers-ai')),
  cap_micro_usd INTEGER NOT NULL CHECK(typeof(cap_micro_usd)='integer' AND cap_micro_usd BETWEEN 1 AND 1000000000000),
  PRIMARY KEY(utc_day,scope)
);
CREATE TABLE billing_provider_budget_admissions (
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provider_kind TEXT NOT NULL CHECK(provider_kind IN ('openai-chat-completions','cloudflare-workers-ai')),
  admitted_at INTEGER NOT NULL CHECK(typeof(admitted_at)='integer' AND admitted_at BETWEEN 0 AND 9007199254740991),
  utc_day INTEGER NOT NULL CHECK(typeof(utc_day)='integer' AND utc_day=admitted_at/86400000),
  max_cost_micro_usd INTEGER NOT NULL CHECK(typeof(max_cost_micro_usd)='integer' AND max_cost_micro_usd BETWEEN 1 AND 1000000000000),
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id,request_id) REFERENCES billing_usage_reservations(user_id,request_id)
);
CREATE INDEX billing_provider_budget_day ON billing_provider_budget_admissions(utc_day,provider_kind);
CREATE TRIGGER billing_budget_binding_guard BEFORE INSERT ON billing_provider_budget_admissions
BEGIN
  -- Rates are deliberately limited to 1e9 in this prototype so SQLite's
  -- integer products and sum cannot overflow signed 64-bit arithmetic.
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_usage_reservations r
    WHERE r.user_id=NEW.user_id AND r.request_id=NEW.request_id
    AND r.status='held' AND r.max_tool_credits=0
    AND r.input_rate_micro_usd<=1000000000 AND r.output_rate_micro_usd<=1000000000
    AND r.held_at=NEW.admitted_at
    AND NEW.max_cost_micro_usd=(r.max_input_tokens*r.input_rate_micro_usd+
      r.max_output_tokens*r.output_rate_micro_usd+999999)/1000000)
  THEN RAISE(ABORT,'synthetic_budget_binding_mismatch') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope='global'
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.max_cost_micro_usd) FROM billing_provider_budget_admissions a
        WHERE a.utc_day=NEW.utc_day),0))
  THEN RAISE(ABORT,'synthetic_global_budget_unavailable') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope=NEW.provider_kind
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.max_cost_micro_usd) FROM billing_provider_budget_admissions a
        WHERE a.utc_day=NEW.utc_day AND a.provider_kind=NEW.provider_kind),0))
  THEN RAISE(ABORT,'synthetic_provider_budget_unavailable') END;
END;
CREATE TRIGGER billing_dispatch_requires_budget BEFORE INSERT ON billing_provider_dispatches
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_budget_admissions a
    WHERE a.user_id=NEW.user_id AND a.request_id=NEW.request_id
    AND a.provider_kind=NEW.provider_kind AND a.admitted_at=NEW.dispatched_at)
  THEN RAISE(ABORT,'synthetic_dispatch_budget_missing') END;
END;
CREATE TRIGGER billing_budget_limit_no_update BEFORE UPDATE ON billing_provider_daily_limits
BEGIN SELECT RAISE(ABORT,'synthetic_budget_append_only'); END;
CREATE TRIGGER billing_budget_limit_no_delete BEFORE DELETE ON billing_provider_daily_limits
BEGIN SELECT RAISE(ABORT,'synthetic_budget_append_only'); END;
CREATE TRIGGER billing_budget_admission_no_update BEFORE UPDATE ON billing_provider_budget_admissions
BEGIN SELECT RAISE(ABORT,'synthetic_budget_append_only'); END;
CREATE TRIGGER billing_budget_admission_no_delete BEFORE DELETE ON billing_provider_budget_admissions
BEGIN SELECT RAISE(ABORT,'synthetic_budget_append_only'); END;
