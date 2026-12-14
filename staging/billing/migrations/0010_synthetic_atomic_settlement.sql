-- ISOLATED SYNTHETIC STAGING ONLY. Do not apply to remote/production.
-- One terminal record atomically closes both synthetic ledgers.
CREATE TABLE billing_journal_managed_requests (
  user_id TEXT NOT NULL,request_id TEXT NOT NULL,
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id,request_id) REFERENCES billing_usage_reservations(user_id,request_id)
);
CREATE TABLE billing_provider_finalizations (
  user_id TEXT NOT NULL,request_id TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK(resolution IN ('measured','undispatched_cancelled')),
  cost_micro_usd INTEGER NOT NULL CHECK(typeof(cost_micro_usd)='integer' AND cost_micro_usd BETWEEN 0 AND 1000000000000),
  billed_credits INTEGER NOT NULL CHECK(typeof(billed_credits)='integer' AND billed_credits BETWEEN 0 AND 1000000000),
  finalized_at INTEGER NOT NULL CHECK(typeof(finalized_at)='integer' AND finalized_at BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(user_id,request_id),
  FOREIGN KEY(user_id,request_id) REFERENCES billing_journal_managed_requests(user_id,request_id)
);
CREATE VIEW billing_provider_budget_exposure AS
SELECT a.*,COALESCE(f.cost_micro_usd,a.max_cost_micro_usd) AS encumbered_micro_usd
FROM billing_provider_budget_admissions a LEFT JOIN billing_provider_finalizations f
 ON f.user_id=a.user_id AND f.request_id=a.request_id;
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
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope='global'
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_provider_budget_exposure a
        WHERE a.utc_day=NEW.utc_day),0))
  THEN RAISE(ABORT,'synthetic_global_budget_unavailable') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_daily_limits p
    WHERE p.utc_day=NEW.utc_day AND p.scope=NEW.provider_kind
    AND p.cap_micro_usd>=NEW.max_cost_micro_usd+
      COALESCE((SELECT SUM(a.encumbered_micro_usd) FROM billing_provider_budget_exposure a
        WHERE a.utc_day=NEW.utc_day AND a.provider_kind=NEW.provider_kind),0))
  THEN RAISE(ABORT,'synthetic_provider_budget_unavailable') END;
END;

CREATE TRIGGER billing_managed_insert_guard BEFORE INSERT ON billing_journal_managed_requests
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_journal_managed_requests m WHERE m.user_id=NEW.user_id AND m.request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM billing_usage_reservations r WHERE r.user_id=NEW.user_id AND r.request_id=NEW.request_id AND r.status='held' AND r.max_tool_credits=0)
 OR EXISTS(SELECT 1 FROM billing_credit_ledger l WHERE l.user_id=NEW.user_id AND l.source_key=NEW.request_id AND l.event_type='usage')
 THEN RAISE(ABORT,'synthetic_managed_identity_conflict') END;
END;
CREATE TRIGGER billing_managed_no_update BEFORE UPDATE ON billing_journal_managed_requests
BEGIN SELECT RAISE(ABORT,'synthetic_finalization_append_only'); END;
CREATE TRIGGER billing_managed_no_delete BEFORE DELETE ON billing_journal_managed_requests
BEGIN SELECT RAISE(ABORT,'synthetic_finalization_append_only'); END;
CREATE TRIGGER billing_finalization_guard BEFORE INSERT ON billing_provider_finalizations
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_provider_finalizations f WHERE f.user_id=NEW.user_id AND f.request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM billing_journal_managed_requests m JOIN billing_usage_reservations r USING(user_id,request_id)
 WHERE m.user_id=NEW.user_id AND m.request_id=NEW.request_id AND r.status='held' AND NEW.finalized_at>=r.held_at)
 OR EXISTS(SELECT 1 FROM billing_credit_ledger l WHERE l.user_id=NEW.user_id AND l.source_key=NEW.request_id AND l.event_type='usage')
 THEN RAISE(ABORT,'synthetic_finalization_conflict') END;
 SELECT CASE WHEN NEW.resolution='undispatched_cancelled' AND
 (NEW.cost_micro_usd<>0 OR NEW.billed_credits<>0 OR EXISTS(SELECT 1 FROM billing_provider_dispatches d WHERE d.user_id=NEW.user_id AND d.request_id=NEW.request_id))
 THEN RAISE(ABORT,'synthetic_cancel_dispatch_exists') END;
 SELECT CASE WHEN NEW.resolution='measured' AND NOT EXISTS(
 SELECT 1 FROM billing_usage_reservations r
 JOIN billing_provider_budget_admissions a USING(user_id,request_id)
 JOIN billing_provider_dispatches d USING(user_id,request_id)
 JOIN billing_provider_outcomes o USING(user_id,request_id)
 WHERE r.user_id=NEW.user_id AND r.request_id=NEW.request_id AND o.outcome='measured'
 AND a.provider_kind=d.provider_kind AND a.admitted_at=d.dispatched_at
 AND d.model_id=r.model_id AND d.rate_version=r.rate_version
 AND o.input_tokens<=r.max_input_tokens AND o.output_tokens<=r.max_output_tokens
 AND r.input_rate_micro_usd<=1000000000 AND r.output_rate_micro_usd<=1000000000
 AND NEW.finalized_at>=o.recorded_at
 AND NEW.cost_micro_usd=(o.input_tokens*r.input_rate_micro_usd+o.output_tokens*r.output_rate_micro_usd+999999)/1000000
 AND o.estimated_cost_micro_usd=CAST(NEW.cost_micro_usd AS TEXT)
 AND NEW.cost_micro_usd<=a.max_cost_micro_usd
 AND NEW.billed_credits=(NEW.cost_micro_usd+r.credit_value_micro_usd-1)/r.credit_value_micro_usd
 AND NEW.billed_credits<=r.max_credits)
 THEN RAISE(ABORT,'synthetic_measured_evidence_mismatch') END;
END;
CREATE TRIGGER billing_managed_reservation_guard BEFORE UPDATE ON billing_usage_reservations
WHEN EXISTS(SELECT 1 FROM billing_journal_managed_requests m WHERE m.user_id=OLD.user_id AND m.request_id=OLD.request_id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_finalizations f
 WHERE f.user_id=OLD.user_id AND f.request_id=OLD.request_id AND f.finalized_at=NEW.finalized_at
 AND f.billed_credits=NEW.finalized_credits AND
 ((f.resolution='measured' AND NEW.status='settled' AND NEW.billed_tool_credits=0
 AND EXISTS(SELECT 1 FROM billing_provider_outcomes o WHERE o.user_id=OLD.user_id AND o.request_id=OLD.request_id
 AND o.input_tokens=NEW.billed_input_tokens AND o.output_tokens=NEW.billed_output_tokens))
 OR (f.resolution='undispatched_cancelled' AND NEW.status='released')))
 THEN RAISE(ABORT,'synthetic_managed_requires_finalization') END;
END;
CREATE TRIGGER billing_managed_debit_guard BEFORE INSERT ON billing_credit_ledger
WHEN NEW.event_type='usage' AND EXISTS(SELECT 1 FROM billing_journal_managed_requests m WHERE m.user_id=NEW.user_id AND m.request_id=NEW.source_key)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_provider_finalizations f JOIN billing_usage_reservations r USING(user_id,request_id)
 WHERE f.user_id=NEW.user_id AND f.request_id=NEW.source_key AND f.resolution='measured'
 AND r.status='settled' AND NEW.delta=-f.billed_credits AND NEW.created_at=f.finalized_at)
 THEN RAISE(ABORT,'synthetic_managed_debit_requires_finalization') END;
END;
CREATE TRIGGER billing_finalization_apply AFTER INSERT ON billing_provider_finalizations
BEGIN
 UPDATE billing_usage_reservations SET
 status=CASE NEW.resolution WHEN 'measured' THEN 'settled' ELSE 'released' END,
 finalized_at=NEW.finalized_at,finalized_credits=NEW.billed_credits,
 billed_input_tokens=COALESCE((SELECT input_tokens FROM billing_provider_outcomes WHERE user_id=NEW.user_id AND request_id=NEW.request_id),0),
 billed_output_tokens=COALESCE((SELECT output_tokens FROM billing_provider_outcomes WHERE user_id=NEW.user_id AND request_id=NEW.request_id),0),
 billed_tool_credits=0
 WHERE user_id=NEW.user_id AND request_id=NEW.request_id;
 INSERT INTO billing_credit_ledger(id,user_id,order_id,event_type,source_key,delta,created_at)
 SELECT 'JOURNAL:usage:'||lower(hex(randomblob(16))),NEW.user_id,NULL,'usage',NEW.request_id,-NEW.billed_credits,NEW.finalized_at
 WHERE NEW.billed_credits>0;
END;
CREATE TRIGGER billing_finalization_no_update BEFORE UPDATE ON billing_provider_finalizations
BEGIN SELECT RAISE(ABORT,'synthetic_finalization_append_only'); END;
CREATE TRIGGER billing_finalization_no_delete BEFORE DELETE ON billing_provider_finalizations
BEGIN SELECT RAISE(ABORT,'synthetic_finalization_append_only'); END;
-- Prevent INSERT OR REPLACE from rewriting durable evidence.
CREATE TRIGGER billing_evidence_no_replace_0 BEFORE INSERT ON billing_provider_budget_admissions
WHEN EXISTS(SELECT 1 FROM billing_provider_budget_admissions x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'synthetic_evidence_append_only'); END;
CREATE TRIGGER billing_evidence_no_replace_1 BEFORE INSERT ON billing_provider_dispatches
WHEN EXISTS(SELECT 1 FROM billing_provider_dispatches x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'synthetic_evidence_append_only'); END;
CREATE TRIGGER billing_evidence_no_replace_2 BEFORE INSERT ON billing_provider_outcomes
WHEN EXISTS(SELECT 1 FROM billing_provider_outcomes x WHERE x.user_id=NEW.user_id AND x.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'synthetic_evidence_append_only'); END;
CREATE TRIGGER billing_limits_no_replace BEFORE INSERT ON billing_provider_daily_limits
WHEN EXISTS(SELECT 1 FROM billing_provider_daily_limits x WHERE x.utc_day=NEW.utc_day AND x.scope=NEW.scope)
BEGIN SELECT RAISE(ABORT,'synthetic_evidence_append_only'); END;

-- SQLite REPLACE may bypass delete triggers when recursive triggers are off.
-- Protect existing managed reservations and ledger rows from replacement.
CREATE TRIGGER billing_managed_reservation_no_replace BEFORE INSERT ON billing_usage_reservations
WHEN EXISTS(SELECT 1 FROM billing_journal_managed_requests m WHERE m.user_id=NEW.user_id AND m.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'synthetic_managed_evidence_append_only'); END;
CREATE TRIGGER billing_managed_ledger_no_replace BEFORE INSERT ON billing_credit_ledger
WHEN EXISTS(SELECT 1 FROM billing_credit_ledger l JOIN billing_journal_managed_requests m
 ON m.user_id=l.user_id AND m.request_id=l.source_key
 WHERE l.event_type='usage' AND (l.id=NEW.id OR
 (l.user_id=NEW.user_id AND l.event_type=NEW.event_type AND l.source_key=NEW.source_key)))
BEGIN SELECT RAISE(ABORT,'synthetic_managed_evidence_append_only'); END;
