-- OPTIONAL synthetic-only extension. Apply after company-expense-ledger-offline.sql
-- on a fresh disposable DB. Not a production migration or verified cash balance.
-- All amounts are integer microUSD, at the draft 1 milli-credit = 1 microUSD rate.
CREATE TABLE company_funding_envelope_fixture (
 id INTEGER PRIMARY KEY CHECK(id=1),
 cap_micro_usd INTEGER NOT NULL CHECK(cap_micro_usd BETWEEN 1 AND 1000000000000)
) STRICT;
CREATE TRIGGER company_funding_seed_guard BEFORE INSERT ON company_funding_envelope_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_funding_envelope_fixture)
 OR NOT EXISTS(SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1)
 OR EXISTS(SELECT 1 FROM company_credit_terms)
 OR EXISTS(SELECT 1 FROM company_topup_grant_fixture)
 OR EXISTS(SELECT 1 FROM company_credit_holds)
 OR EXISTS(SELECT 1 FROM company_free_holds_fixture)
 OR EXISTS(SELECT 1 FROM company_expense_receipts)
 OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture)
 THEN RAISE(ABORT,'funding envelope requires fresh synthetic fixture') END;
END;
CREATE TRIGGER company_funding_no_update BEFORE UPDATE ON company_funding_envelope_fixture BEGIN SELECT RAISE(ABORT,'immutable funding envelope'); END;
CREATE TRIGGER company_funding_no_delete BEFORE DELETE ON company_funding_envelope_fixture BEGIN SELECT RAISE(ABORT,'immutable funding envelope'); END;
-- Explicit synthetic free-user daily allowance; no commercial quota activation.
CREATE TABLE company_free_policy_fixture (
 id INTEGER PRIMARY KEY CHECK(id=1), daily_micro_usd INTEGER NOT NULL CHECK(daily_micro_usd BETWEEN 1 AND 2000000)
) STRICT;
CREATE TRIGGER company_free_policy_insert BEFORE INSERT ON company_free_policy_fixture WHEN EXISTS(SELECT 1 FROM company_free_policy_fixture) BEGIN SELECT RAISE(ABORT,'immutable free policy'); END;
CREATE TRIGGER company_free_policy_update BEFORE UPDATE ON company_free_policy_fixture BEGIN SELECT RAISE(ABORT,'immutable free policy'); END;
CREATE TRIGGER company_free_policy_delete BEFORE DELETE ON company_free_policy_fixture BEGIN SELECT RAISE(ABORT,'immutable free policy'); END;
CREATE TABLE company_free_holds_fixture (
 job_id TEXT PRIMARY KEY NOT NULL CHECK(length(job_id) BETWEEN 1 AND 128),
 user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 128),
 held_ms INTEGER NOT NULL CHECK(held_ms BETWEEN 0 AND 253402300799999),
 max_units INTEGER NOT NULL CHECK(max_units BETWEEN 1 AND 2000000),
 provider TEXT NOT NULL,rate_version TEXT NOT NULL
) STRICT;
CREATE TRIGGER company_free_hold_update BEFORE UPDATE ON company_free_holds_fixture BEGIN SELECT RAISE(ABORT,'immutable free hold'); END;
CREATE TRIGGER company_free_hold_delete BEFORE DELETE ON company_free_holds_fixture BEGIN SELECT RAISE(ABORT,'immutable free hold'); END;
CREATE TRIGGER company_free_hold_guard BEFORE INSERT ON company_free_holds_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=NEW.job_id OR (user_id=NEW.user_id AND held_ms>NEW.held_ms))
 OR EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=NEW.job_id)
 OR EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=NEW.job_id)
 THEN RAISE(ABORT,'free job conflict') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0 AND headroom_micro_usd>=NEW.max_units)
 OR NOT EXISTS(SELECT 1 FROM company_free_policy_fixture p WHERE p.daily_micro_usd>=NEW.max_units+COALESCE((SELECT sum(COALESCE(r.cost_micro_usd,h.max_units)) FROM company_free_holds_fixture h LEFT JOIN company_expense_receipts r ON r.job_id=h.job_id WHERE h.user_id=NEW.user_id AND (h.held_ms+25200000)/86400000=(NEW.held_ms+25200000)/86400000),0))
 THEN RAISE(ABORT,'free funding unavailable') END;
END;
CREATE TRIGGER company_paid_free_conflict BEFORE INSERT ON company_credit_holds WHEN EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=NEW.job_id) BEGIN SELECT RAISE(ABORT,'free job conflict'); END;
CREATE TRIGGER company_free_settlement_guard BEFORE INSERT ON company_expense_receipts
WHEN EXISTS(SELECT 1 FROM company_free_holds_fixture WHERE job_id=NEW.job_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_free_holds_fixture h WHERE h.job_id=NEW.job_id AND NEW.bucket='free' AND NEW.debit_microcredits=0 AND NEW.incurred_ms>=h.held_ms AND NEW.provider=h.provider AND NEW.rate_version=h.rate_version AND NEW.cost_micro_usd<=h.max_units)
 THEN RAISE(ABORT,'invalid free settlement') END;
END;
-- Conservatively retain every issued but unconsumed credit, even expired ones.
-- A pending paid call reserves additional exposure: its cost can be incurred
-- without charging the customer. Actual settlement replaces that extra hold.
-- Unreserved free costs remain recordable, including overrun; do not hide spend.
CREATE VIEW company_funding_exposure_fixture AS
WITH totals AS (
 SELECT COALESCE((SELECT sum(grant_units) FROM company_credit_terms),0)+COALESCE((SELECT sum(units) FROM company_topup_grant_fixture),0)-COALESCE((SELECT sum(debit_microcredits) FROM company_expense_receipts),0) AS credit_liability,
 COALESCE((SELECT sum(h.max_units) FROM company_credit_holds h WHERE NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.job_id=h.job_id)),0)+COALESCE((SELECT sum(h.max_units) FROM company_free_holds_fixture h WHERE NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.job_id=h.job_id)),0) AS pending_exposure,
 COALESCE((SELECT sum(cost_micro_usd) FROM company_expense_receipts),0) AS recorded_cost
), exposure AS (
 SELECT *,credit_liability+pending_exposure+recorded_cost AS committed_micro_usd FROM totals
)
SELECT cap_micro_usd,credit_liability,pending_exposure,recorded_cost,committed_micro_usd,
 max(0,cap_micro_usd-committed_micro_usd) AS headroom_micro_usd,
 max(0,committed_micro_usd-cap_micro_usd) AS overrun_micro_usd
FROM company_funding_envelope_fixture CROSS JOIN exposure
WHERE typeof(credit_liability)='integer' AND credit_liability>=0
 AND typeof(pending_exposure)='integer' AND pending_exposure>=0
 AND typeof(recorded_cost)='integer' AND recorded_cost>=0
 AND typeof(committed_micro_usd)='integer' AND committed_micro_usd>=0;
-- These are upper bounds for additional grants alone, NOT customer capacity
-- guarantees: calls require additional risk headroom and individual credits.
CREATE VIEW company_funding_grant_capacity_fixture AS
SELECT *,headroom_micro_usd/500000 AS basic_grants_only,headroom_micro_usd/2000000 AS pro_grants_only
FROM company_funding_exposure_fixture;
CREATE TRIGGER company_funding_term_guard BEFORE INSERT ON company_credit_terms BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE committed_micro_usd<=cap_micro_usd AND NEW.grant_units<=headroom_micro_usd)
 THEN RAISE(ABORT,'company funding unavailable') END;
END;
CREATE TRIGGER company_funding_topup_guard BEFORE INSERT ON company_topup_grant_fixture BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE committed_micro_usd<=cap_micro_usd AND NEW.units<=headroom_micro_usd)
 THEN RAISE(ABORT,'company funding unavailable') END;
END;
CREATE TRIGGER company_funding_hold_guard BEFORE INSERT ON company_credit_holds BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_funding_exposure_fixture WHERE committed_micro_usd<=cap_micro_usd AND NEW.max_units<=headroom_micro_usd)
 THEN RAISE(ABORT,'company funding unavailable') END;
END;

-- Optional synthetic task budget. Each covered step consumes one immutable slot.
-- Global and customer holds already account for these costs; do not count twice.
CREATE TABLE company_task_budget_fixture (
 task_id TEXT PRIMARY KEY NOT NULL CHECK(length(task_id) BETWEEN 1 AND 128),
 user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 128),
 term_id TEXT,
 deadline_ms INTEGER NOT NULL CHECK(deadline_ms BETWEEN 1 AND 253402300799999),
 cap_micro_usd INTEGER NOT NULL CHECK(cap_micro_usd BETWEEN 1 AND 1000000000)
) STRICT;
CREATE TRIGGER company_task_budget_insert BEFORE INSERT ON company_task_budget_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_task_budget_fixture WHERE task_id=NEW.task_id)
 OR (NEW.term_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM company_credit_terms WHERE term_id=NEW.term_id AND user_id=NEW.user_id)) THEN RAISE(ABORT,'invalid task budget') END;
END;
CREATE TRIGGER company_task_budget_update BEFORE UPDATE ON company_task_budget_fixture BEGIN SELECT RAISE(ABORT,'immutable task budget'); END;
CREATE TRIGGER company_task_budget_delete BEFORE DELETE ON company_task_budget_fixture BEGIN SELECT RAISE(ABORT,'immutable task budget'); END;
CREATE TABLE company_task_step_fixture (
 task_id TEXT NOT NULL,step_id TEXT NOT NULL CHECK(length(step_id) BETWEEN 1 AND 128),job_id TEXT NOT NULL UNIQUE,
 max_units INTEGER NOT NULL CHECK(max_units BETWEEN 1 AND 2000000),
 PRIMARY KEY(task_id,step_id)
) STRICT;
CREATE VIEW company_task_budget_remaining_fixture AS
SELECT t.*,t.cap_micro_usd-COALESCE((SELECT sum(COALESCE(r.cost_micro_usd,s.max_units)) FROM company_task_step_fixture s LEFT JOIN company_expense_receipts r ON r.job_id=s.job_id WHERE s.task_id=t.task_id),0) AS remaining
FROM company_task_budget_fixture t;
CREATE TRIGGER company_task_step_insert BEFORE INSERT ON company_task_step_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_task_step_fixture WHERE job_id=NEW.job_id OR (task_id=NEW.task_id AND step_id=NEW.step_id))
 OR EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=NEW.job_id)
 OR NOT EXISTS(SELECT 1 FROM company_task_budget_remaining_fixture t WHERE t.task_id=NEW.task_id AND t.remaining>=NEW.max_units AND (
  (t.term_id IS NULL AND EXISTS(SELECT 1 FROM company_free_holds_fixture h WHERE h.job_id=NEW.job_id AND h.user_id=t.user_id AND h.max_units=NEW.max_units AND h.held_ms<t.deadline_ms)) OR
  (t.term_id IS NOT NULL AND EXISTS(SELECT 1 FROM company_credit_holds h WHERE h.job_id=NEW.job_id AND h.term_id=t.term_id AND h.user_id=t.user_id AND h.max_units=NEW.max_units AND h.held_ms<t.deadline_ms))))
 THEN RAISE(ABORT,'task budget unavailable') END;
END;
CREATE TRIGGER company_task_step_update BEFORE UPDATE ON company_task_step_fixture BEGIN SELECT RAISE(ABORT,'immutable task step'); END;
CREATE TRIGGER company_task_step_delete BEFORE DELETE ON company_task_step_fixture BEGIN SELECT RAISE(ABORT,'immutable task step'); END;
