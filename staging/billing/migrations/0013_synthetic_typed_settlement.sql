-- Offline synthetic staging only. One wallet and shared global/provider caps.
-- Non-text usage is never represented as fake tokens. One typed dimension per attempt.
CREATE TABLE billing_typed_attempts (
 user_id TEXT NOT NULL REFERENCES users(id),request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 10 AND 160),
 provider_kind TEXT NOT NULL CHECK(provider_kind IN ('openai-chat-completions','cloudflare-workers-ai','external-fixture')),
 model_id TEXT NOT NULL,rate_version TEXT NOT NULL,
 modality TEXT NOT NULL CHECK(modality IN ('image','voice','embedding','tool','external')),
 max_units INTEGER NOT NULL CHECK(typeof(max_units)='integer' AND max_units BETWEEN 1 AND 1000000000),
 rate_micro_usd INTEGER NOT NULL CHECK(typeof(rate_micro_usd)='integer' AND rate_micro_usd BETWEEN 1 AND 1000000000),
 unit_divisor INTEGER NOT NULL CHECK(unit_divisor=CASE modality WHEN 'voice' THEN 60000 WHEN 'embedding' THEN 1000000 ELSE 1 END),
 credit_value_micro_usd INTEGER NOT NULL CHECK(typeof(credit_value_micro_usd)='integer' AND credit_value_micro_usd BETWEEN 1 AND 1000000000000),
 max_cost_micro_usd INTEGER NOT NULL CHECK(typeof(max_cost_micro_usd)='integer' AND max_cost_micro_usd BETWEEN 1 AND 1000000000000 AND max_cost_micro_usd=(max_units*rate_micro_usd+unit_divisor-1)/unit_divisor),
 max_credits INTEGER NOT NULL CHECK(typeof(max_credits)='integer' AND max_credits BETWEEN 1 AND 1000000000 AND max_credits=(max_cost_micro_usd+credit_value_micro_usd-1)/credit_value_micro_usd),
 admitted_at INTEGER NOT NULL CHECK(typeof(admitted_at)='integer' AND admitted_at BETWEEN 0 AND 9007199254740991),
 utc_day INTEGER NOT NULL CHECK(utc_day=admitted_at/86400000),
 PRIMARY KEY(user_id,request_id)
);
CREATE TABLE billing_typed_external_limits (
 utc_day INTEGER PRIMARY KEY CHECK(typeof(utc_day)='integer' AND utc_day>=0),
 cap_micro_usd INTEGER NOT NULL CHECK(typeof(cap_micro_usd)='integer' AND cap_micro_usd BETWEEN 1 AND 1000000000000)
);
CREATE TABLE billing_typed_dispatches (
 user_id TEXT NOT NULL,request_id TEXT NOT NULL,dispatched_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,request_id),FOREIGN KEY(user_id,request_id) REFERENCES billing_typed_attempts(user_id,request_id)
);
CREATE TABLE billing_typed_outcomes (
 user_id TEXT NOT NULL,request_id TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('measured','unknown','invalid','over_ceiling')),
 measured_units INTEGER,recorded_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,request_id),FOREIGN KEY(user_id,request_id) REFERENCES billing_typed_dispatches(user_id,request_id),
 CHECK((outcome='measured' AND typeof(measured_units)='integer' AND measured_units BETWEEN 1 AND 1000000000)
 OR (outcome<>'measured' AND measured_units IS NULL))
);
CREATE TABLE billing_typed_finalizations (
 user_id TEXT NOT NULL,request_id TEXT NOT NULL,resolution TEXT NOT NULL CHECK(resolution IN ('measured','undispatched_cancelled')),
 cost_micro_usd INTEGER NOT NULL CHECK(typeof(cost_micro_usd)='integer' AND cost_micro_usd BETWEEN 0 AND 1000000000000),
 billed_credits INTEGER NOT NULL CHECK(typeof(billed_credits)='integer' AND billed_credits BETWEEN 0 AND 1000000000),
 finalized_at INTEGER NOT NULL CHECK(typeof(finalized_at)='integer' AND finalized_at BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(user_id,request_id),FOREIGN KEY(user_id,request_id) REFERENCES billing_typed_attempts(user_id,request_id)
);
CREATE VIEW billing_shared_cost_exposure AS
 SELECT user_id,request_id,provider_kind,utc_day,encumbered_micro_usd,is_unresolved,resolution_day FROM billing_provider_carry_exposure
 UNION ALL SELECT a.user_id,a.request_id,a.provider_kind,a.utc_day,COALESCE(f.cost_micro_usd,a.max_cost_micro_usd),
 CASE WHEN f.request_id IS NULL THEN 1 ELSE 0 END,f.finalized_at/86400000
 FROM billing_typed_attempts a LEFT JOIN billing_typed_finalizations f USING(user_id,request_id);
CREATE VIEW billing_shared_wallet_holds AS
 SELECT user_id,request_id,max_credits FROM billing_usage_reservations WHERE status='held'
 UNION ALL SELECT a.user_id,a.request_id,a.max_credits FROM billing_typed_attempts a
 LEFT JOIN billing_typed_finalizations f USING(user_id,request_id) WHERE f.request_id IS NULL;
CREATE TRIGGER billing_typed_admission_guard BEFORE INSERT ON billing_typed_attempts BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_usage_reservations WHERE user_id=NEW.user_id AND request_id=NEW.request_id)
 OR EXISTS(SELECT 1 FROM billing_credit_ledger WHERE user_id=NEW.user_id AND source_key=NEW.request_id AND event_type='usage')
 OR EXISTS(SELECT 1 FROM billing_typed_attempts WHERE user_id=NEW.user_id AND request_id=NEW.request_id)
 THEN RAISE(ABORT,'typed_identity_conflict') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_wallets w WHERE w.user_id=NEW.user_id AND w.debt_credits=0
 AND w.available_credits>=NEW.max_credits+COALESCE((SELECT SUM(max_credits) FROM billing_shared_wallet_holds WHERE user_id=NEW.user_id),0))
 THEN RAISE(ABORT,'typed_wallet_capacity') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_shared_cost_exposure WHERE utc_day>NEW.utc_day)
 OR EXISTS(SELECT 1 FROM billing_typed_outcomes WHERE outcome='over_ceiling')
 OR EXISTS(SELECT 1 FROM billing_provider_outcomes o JOIN billing_usage_reservations r USING(user_id,request_id)
 LEFT JOIN billing_provider_finalizations f USING(user_id,request_id)
 WHERE f.request_id IS NULL AND o.outcome='measured' AND
 (o.input_tokens>r.max_input_tokens OR o.output_tokens>r.max_output_tokens OR
 o.estimated_cost_micro_usd<>CAST((o.input_tokens*r.input_rate_micro_usd+o.output_tokens*r.output_rate_micro_usd+999999)/1000000 AS TEXT)))
 THEN RAISE(ABORT,'typed_unbounded_or_stale_budget') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p WHERE p.utc_day=NEW.utc_day AND p.scope='global'
 AND p.cap_micro_usd>=NEW.max_cost_micro_usd+COALESCE((SELECT SUM(encumbered_micro_usd) FROM billing_shared_cost_exposure a
 WHERE a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day))),0))
 THEN RAISE(ABORT,'typed_global_cap') END;
 SELECT CASE WHEN COALESCE(CASE WHEN NEW.provider_kind='external-fixture' THEN
 (SELECT cap_micro_usd FROM billing_typed_external_limits WHERE utc_day=NEW.utc_day)
 ELSE (SELECT cap_micro_usd FROM billing_provider_daily_limits WHERE utc_day=NEW.utc_day AND scope=NEW.provider_kind) END,0)
 < NEW.max_cost_micro_usd+COALESCE((SELECT SUM(encumbered_micro_usd) FROM billing_shared_cost_exposure a
 WHERE a.provider_kind=NEW.provider_kind AND (a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day)))),0)
 THEN RAISE(ABORT,'typed_provider_cap') END;
END;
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
  SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_shared_cost_exposure a WHERE a.utc_day>NEW.utc_day)
    THEN RAISE(ABORT,'synthetic_budget_clock_regression') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_typed_outcomes WHERE outcome='over_ceiling')
    THEN RAISE(ABORT,'synthetic_budget_unbounded_exposure') END;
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
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_shared_cost_exposure a
        WHERE a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day))),0))
  THEN RAISE(ABORT,'synthetic_global_budget_unavailable') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope=NEW.provider_kind
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_shared_cost_exposure a
        WHERE (a.utc_day=NEW.utc_day OR (a.utc_day<NEW.utc_day AND (a.is_unresolved=1 OR a.resolution_day>=NEW.utc_day))) AND a.provider_kind=NEW.provider_kind),0))
  THEN RAISE(ABORT,'synthetic_provider_budget_unavailable') END;
END;


DROP TRIGGER billing_usage_hold_capacity;
CREATE TRIGGER billing_usage_hold_capacity BEFORE INSERT ON billing_usage_reservations BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_typed_attempts WHERE user_id=NEW.user_id AND request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM billing_wallets w WHERE w.user_id=NEW.user_id AND w.debt_credits=0
 AND w.available_credits>=NEW.max_credits+COALESCE((SELECT SUM(max_credits) FROM billing_shared_wallet_holds WHERE user_id=NEW.user_id),0))
 THEN RAISE(ABORT,'billing_reserved_credits_insufficient') END;
END;
DROP TRIGGER billing_usage_debit_holds_guard;
CREATE TRIGGER billing_usage_debit_holds_guard BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN
 SELECT CASE WHEN COALESCE((SELECT available_credits FROM billing_wallets WHERE user_id=NEW.user_id AND debt_credits=0),0)
 < -NEW.delta+COALESCE((SELECT SUM(max_credits) FROM billing_shared_wallet_holds WHERE user_id=NEW.user_id),0)
 THEN RAISE(ABORT,'billing_reserved_credits_insufficient') END;
END;
CREATE TRIGGER billing_typed_dispatch_guard BEFORE INSERT ON billing_typed_dispatches BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_typed_attempts a WHERE a.user_id=NEW.user_id AND a.request_id=NEW.request_id AND a.admitted_at=NEW.dispatched_at)
 OR EXISTS(SELECT 1 FROM billing_typed_finalizations WHERE user_id=NEW.user_id AND request_id=NEW.request_id)
 THEN RAISE(ABORT,'typed_dispatch_denied') END;
END;
CREATE TRIGGER billing_typed_outcome_guard BEFORE INSERT ON billing_typed_outcomes BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_typed_dispatches d JOIN billing_typed_attempts a USING(user_id,request_id)
 WHERE d.user_id=NEW.user_id AND d.request_id=NEW.request_id AND NEW.recorded_at>=d.dispatched_at
 AND (NEW.outcome<>'measured' OR NEW.measured_units<=a.max_units))
 OR EXISTS(SELECT 1 FROM billing_typed_finalizations WHERE user_id=NEW.user_id AND request_id=NEW.request_id)
 THEN RAISE(ABORT,'typed_outcome_denied') END;
END;
CREATE TRIGGER billing_typed_finalize_guard BEFORE INSERT ON billing_typed_finalizations BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_typed_attempts a WHERE a.user_id=NEW.user_id AND a.request_id=NEW.request_id
 AND NEW.finalized_at>=a.admitted_at AND ((NEW.resolution='undispatched_cancelled' AND NEW.cost_micro_usd=0 AND NEW.billed_credits=0
 AND NOT EXISTS(SELECT 1 FROM billing_typed_dispatches d WHERE d.user_id=a.user_id AND d.request_id=a.request_id))
 OR (NEW.resolution='measured' AND EXISTS(SELECT 1 FROM billing_typed_outcomes o WHERE o.user_id=a.user_id AND o.request_id=a.request_id
 AND o.outcome='measured' AND NEW.finalized_at>=o.recorded_at
 AND NEW.cost_micro_usd=(o.measured_units*a.rate_micro_usd+a.unit_divisor-1)/a.unit_divisor
 AND NEW.billed_credits=(NEW.cost_micro_usd+a.credit_value_micro_usd-1)/a.credit_value_micro_usd
 AND NEW.cost_micro_usd<=a.max_cost_micro_usd AND NEW.billed_credits<=a.max_credits))))
 OR EXISTS(SELECT 1 FROM billing_credit_ledger WHERE user_id=NEW.user_id AND source_key=NEW.request_id AND event_type='usage')
 THEN RAISE(ABORT,'typed_finalize_denied') END;
END;
CREATE TRIGGER billing_typed_debit_guard BEFORE INSERT ON billing_credit_ledger
WHEN NEW.event_type='usage' AND EXISTS(SELECT 1 FROM billing_typed_attempts WHERE user_id=NEW.user_id AND request_id=NEW.source_key)
BEGIN SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_typed_finalizations f WHERE f.user_id=NEW.user_id AND f.request_id=NEW.source_key
 AND f.resolution='measured' AND NEW.delta=-f.billed_credits AND NEW.created_at=f.finalized_at)
 THEN RAISE(ABORT,'typed_debit_denied') END; END;
CREATE TRIGGER billing_typed_finalize_apply AFTER INSERT ON billing_typed_finalizations BEGIN
 INSERT INTO billing_credit_ledger(id,user_id,order_id,event_type,source_key,delta,created_at)
 SELECT 'TYPED:usage:'||lower(hex(randomblob(16))),NEW.user_id,NULL,'usage',NEW.request_id,-NEW.billed_credits,NEW.finalized_at WHERE NEW.billed_credits>0;
END;
CREATE TRIGGER typed_immutable_update_0 BEFORE UPDATE ON billing_typed_attempts BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_delete_0 BEFORE DELETE ON billing_typed_attempts BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_no_replace_0 BEFORE INSERT ON billing_typed_attempts WHEN EXISTS(SELECT 1 FROM billing_typed_attempts x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id) BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_update_1 BEFORE UPDATE ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_delete_1 BEFORE DELETE ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_no_replace_1 BEFORE INSERT ON billing_typed_dispatches WHEN EXISTS(SELECT 1 FROM billing_typed_dispatches x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id) BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_update_2 BEFORE UPDATE ON billing_typed_outcomes BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_delete_2 BEFORE DELETE ON billing_typed_outcomes BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_no_replace_2 BEFORE INSERT ON billing_typed_outcomes WHEN EXISTS(SELECT 1 FROM billing_typed_outcomes x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id) BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_update_3 BEFORE UPDATE ON billing_typed_finalizations BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_delete_3 BEFORE DELETE ON billing_typed_finalizations BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_no_replace_3 BEFORE INSERT ON billing_typed_finalizations WHEN EXISTS(SELECT 1 FROM billing_typed_finalizations x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id) BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_update_4 BEFORE UPDATE ON billing_typed_external_limits BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_immutable_delete_4 BEFORE DELETE ON billing_typed_external_limits BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER typed_no_replace_4 BEFORE INSERT ON billing_typed_external_limits WHEN EXISTS(SELECT 1 FROM billing_typed_external_limits x WHERE x.utc_day=NEW.utc_day) BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
CREATE TRIGGER billing_typed_ledger_no_replace BEFORE INSERT ON billing_credit_ledger
WHEN EXISTS(SELECT 1 FROM billing_credit_ledger l JOIN billing_typed_attempts a ON a.user_id=l.user_id AND a.request_id=l.source_key
 WHERE l.event_type='usage' AND (l.id=NEW.id OR (l.user_id=NEW.user_id AND l.event_type=NEW.event_type AND l.source_key=NEW.source_key)))
BEGIN SELECT RAISE(ABORT,'typed_append_only'); END;
