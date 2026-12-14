-- ISOLATED SYNTHETIC STAGING ONLY. Never apply remotely without approval.
-- Outstanding admitted maximums survive UTC rollover. Resolved costs count on
-- admission day and resolution day when different (conservative synthetic policy;
-- neither is evidence of the provider's actual billing day).
CREATE VIEW billing_provider_carry_exposure AS
 SELECT a.*,COALESCE(f.cost_micro_usd,a.max_cost_micro_usd) AS encumbered_micro_usd,
 CASE WHEN f.request_id IS NULL THEN 1 ELSE 0 END AS is_unresolved,
 f.finalized_at/86400000 AS resolution_day
 FROM billing_provider_budget_admissions a
 LEFT JOIN billing_provider_finalizations f USING(user_id,request_id);
DROP TRIGGER billing_budget_binding_guard;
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
  -- A stale clock cannot reopen a past budget after a later admission.
  SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_provider_budget_admissions a WHERE a.utc_day>NEW.utc_day)
    THEN RAISE(ABORT,'synthetic_budget_clock_regression') END;
  -- An observed over-ceiling or inconsistent measured receipt is not safely
  -- bounded by its hold. Stop all further admission until reviewed.
  SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_provider_outcomes o
    JOIN billing_provider_budget_admissions a USING(user_id,request_id)
    JOIN billing_usage_reservations r USING(user_id,request_id)
    LEFT JOIN billing_provider_finalizations f USING(user_id,request_id)
    WHERE f.request_id IS NULL AND o.outcome='measured' AND
      (o.input_tokens>r.max_input_tokens OR o.output_tokens>r.max_output_tokens
       OR o.estimated_cost_micro_usd<>CAST((o.input_tokens*r.input_rate_micro_usd+
         o.output_tokens*r.output_rate_micro_usd+999999)/1000000 AS TEXT)
       OR (o.input_tokens*r.input_rate_micro_usd+o.output_tokens*r.output_rate_micro_usd+999999)/1000000>a.max_cost_micro_usd))
    THEN RAISE(ABORT,'synthetic_budget_unbounded_exposure') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope='global'
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_provider_carry_exposure a
        WHERE a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day))),0))
  THEN RAISE(ABORT,'synthetic_global_budget_unavailable') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope=NEW.provider_kind
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_provider_carry_exposure a
        WHERE (a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day))) AND a.provider_kind=NEW.provider_kind),0))
  THEN RAISE(ABORT,'synthetic_provider_budget_unavailable') END;
END;

