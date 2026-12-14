-- Isolated SQLite fixture, NOT a migration or production ledger.
CREATE TABLE company_expense_receipts (
  provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
  receipt_id TEXT NOT NULL CHECK(length(receipt_id) BETWEEN 1 AND 160),
  job_id TEXT NOT NULL UNIQUE CHECK(length(job_id) BETWEEN 1 AND 160),
  bucket TEXT NOT NULL CHECK(bucket IN ('free','basic','pro')),
  rate_version TEXT NOT NULL CHECK(length(rate_version) BETWEEN 1 AND 80),
  incurred_ms INTEGER NOT NULL CHECK(incurred_ms BETWEEN 0 AND 253402300799999),
  cost_micro_usd INTEGER NOT NULL CHECK(cost_micro_usd BETWEEN 0 AND 1000000000000),
  debit_microcredits INTEGER NOT NULL CHECK(debit_microcredits BETWEEN 0 AND cost_micro_usd),
  PRIMARY KEY(provider,receipt_id),
  CHECK(bucket <> 'free' OR debit_microcredits = 0)
) STRICT;
CREATE TRIGGER company_expense_no_update BEFORE UPDATE ON company_expense_receipts
BEGIN SELECT RAISE(ABORT,'immutable expense'); END;
CREATE TRIGGER company_expense_no_delete BEFORE DELETE ON company_expense_receipts
BEGIN SELECT RAISE(ABORT,'immutable expense'); END;
-- Reject conflicting replay, even if an INSERT OR IGNORE is attempted.
CREATE TRIGGER company_expense_replay BEFORE INSERT ON company_expense_receipts
WHEN EXISTS (SELECT 1 FROM company_expense_receipts r
  WHERE (r.provider=NEW.provider AND r.receipt_id=NEW.receipt_id) OR r.job_id=NEW.job_id)
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM company_expense_receipts r
    WHERE r.provider=NEW.provider AND r.receipt_id=NEW.receipt_id AND r.job_id=NEW.job_id
      AND r.bucket=NEW.bucket AND r.rate_version=NEW.rate_version AND r.incurred_ms=NEW.incurred_ms
      AND r.cost_micro_usd=NEW.cost_micro_usd AND r.debit_microcredits=NEW.debit_microcredits)
    THEN RAISE(IGNORE) ELSE RAISE(ABORT,'expense replay conflict') END;
END;
CREATE VIEW company_expense_daily AS
SELECT date(incurred_ms/1000,'unixepoch') AS day_utc, bucket, provider,
  count(*) AS receipt_count, sum(cost_micro_usd) AS cost_micro_usd,
  sum(debit_microcredits) AS debit_microcredits
FROM company_expense_receipts GROUP BY day_utc,bucket,provider;

-- Paid-term fixture: all balances in milli-credits (1 unit = 1 microUSD at draft tariff).
-- Trusted synthetic inputs only; no payment verification, auth, live D1 or global cash allocation.
CREATE TABLE company_credit_terms (
  term_id TEXT PRIMARY KEY NOT NULL, order_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL, sku TEXT NOT NULL CHECK(sku IN ('basic','pro')),
  starts_ms INTEGER NOT NULL CHECK(starts_ms BETWEEN 0 AND 253399708799999),
  ends_ms INTEGER NOT NULL CHECK(ends_ms=starts_ms+2592000000),
  grant_units INTEGER NOT NULL CHECK((sku='basic' AND grant_units=500000) OR (sku='pro' AND grant_units=2000000))
) STRICT;
CREATE TRIGGER company_term_guard BEFORE INSERT ON company_credit_terms BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_terms t WHERE t.term_id=NEW.term_id OR t.order_id=NEW.order_id OR (t.user_id=NEW.user_id AND t.starts_ms<NEW.ends_ms AND t.ends_ms>NEW.starts_ms)) THEN RAISE(ABORT,'duplicate or overlapping term') END;
END;
CREATE TRIGGER company_term_no_update BEFORE UPDATE ON company_credit_terms BEGIN SELECT RAISE(ABORT,'immutable term'); END;
CREATE TRIGGER company_term_no_delete BEFORE DELETE ON company_credit_terms BEGIN SELECT RAISE(ABORT,'immutable term'); END;
CREATE TABLE company_credit_holds (
  job_id TEXT PRIMARY KEY NOT NULL, term_id TEXT NOT NULL, user_id TEXT NOT NULL,
  held_ms INTEGER NOT NULL, max_units INTEGER NOT NULL CHECK(max_units BETWEEN 1 AND 2000000),
  provider TEXT NOT NULL, rate_version TEXT NOT NULL
) STRICT;

-- Top-ups are test-only and provisionally expire with the purchased term.
-- No commercial grants, cash reservation, refunds or top-up revenue posting.
CREATE TABLE company_topup_grant_fixture (
 order_id TEXT PRIMARY KEY NOT NULL CHECK(length(order_id) BETWEEN 1 AND 128),
 receipt_ref TEXT NOT NULL UNIQUE CHECK(length(receipt_ref) BETWEEN 1 AND 128),
 term_id TEXT NOT NULL,user_id TEXT NOT NULL,
 paid_ms INTEGER NOT NULL CHECK(paid_ms>=0),
 units INTEGER NOT NULL CHECK(units BETWEEN 1000 AND 2000000 AND units%1000=0),
 price_micro_usd INTEGER NOT NULL CHECK(price_micro_usd>units*2 AND price_micro_usd<=1000000000),
 amount_idr INTEGER NOT NULL CHECK(amount_idr BETWEEN 1 AND 1000000000),
 version TEXT NOT NULL CHECK(length(version) BETWEEN 1 AND 128)
) STRICT;
CREATE TRIGGER company_topup_guard BEFORE INSERT ON company_topup_grant_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE order_id=NEW.order_id OR receipt_ref=NEW.receipt_ref)
 OR EXISTS(SELECT 1 FROM company_credit_terms WHERE order_id=NEW.order_id)
 OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture WHERE order_id=NEW.order_id OR receipt_ref=NEW.receipt_ref)
 THEN RAISE(ABORT,'duplicate topup') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_credit_terms WHERE term_id=NEW.term_id AND user_id=NEW.user_id AND starts_ms<=NEW.paid_ms AND ends_ms>NEW.paid_ms)
 THEN RAISE(ABORT,'topup term unavailable') END;
 SELECT CASE WHEN NEW.units+COALESCE((SELECT sum(units) FROM company_topup_grant_fixture WHERE term_id=NEW.term_id),0)>10000000
 THEN RAISE(ABORT,'topup term cap') END;
END;
CREATE TRIGGER company_topup_no_update BEFORE UPDATE ON company_topup_grant_fixture BEGIN SELECT RAISE(ABORT,'immutable topup'); END;
CREATE TRIGGER company_topup_no_delete BEFORE DELETE ON company_topup_grant_fixture BEGIN SELECT RAISE(ABORT,'immutable topup'); END;
CREATE TRIGGER company_term_topup_order_guard BEFORE INSERT ON company_credit_terms
WHEN EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE order_id=NEW.order_id)
BEGIN SELECT RAISE(ABORT,'topup order already used'); END;

CREATE VIEW company_credit_balance AS
SELECT t.term_id,t.user_id,t.sku,t.starts_ms,t.ends_ms,t.grant_units+COALESCE((SELECT sum(g.units) FROM company_topup_grant_fixture g WHERE g.term_id=t.term_id),0) AS grant_units,
 COALESCE(SUM(CASE WHEN r.job_id IS NULL THEN h.max_units ELSE 0 END),0) AS held_units,
 COALESCE(SUM(r.debit_microcredits),0) AS spent_units,
 t.grant_units+COALESCE((SELECT sum(g.units) FROM company_topup_grant_fixture g WHERE g.term_id=t.term_id),0)-COALESCE(SUM(CASE WHEN r.job_id IS NULL THEN h.max_units ELSE r.debit_microcredits END),0) AS remaining_units
FROM company_credit_terms t LEFT JOIN company_credit_holds h ON h.term_id=t.term_id
 LEFT JOIN company_expense_receipts r ON r.job_id=h.job_id GROUP BY t.term_id;
CREATE TRIGGER company_hold_guard BEFORE INSERT ON company_credit_holds BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=NEW.job_id) OR EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=NEW.job_id) THEN RAISE(ABORT,'duplicate job') END;
 -- Reserve in nondecreasing effective time within each term. A later hold
 -- or settlement must not fund a historical reservation. This is a
 -- synthetic admission rule, not an authorization for a live ledger.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_holds h LEFT JOIN company_expense_receipts r ON r.job_id=h.job_id WHERE h.term_id=NEW.term_id AND (h.held_ms>NEW.held_ms OR r.incurred_ms>NEW.held_ms)) THEN RAISE(ABORT,'backdated hold: reconciliation required') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_credit_balance b WHERE b.term_id=NEW.term_id AND b.user_id=NEW.user_id AND NEW.held_ms>=b.starts_ms AND NEW.held_ms<b.ends_ms AND b.remaining_units-COALESCE((SELECT sum(g.units) FROM company_topup_grant_fixture g WHERE g.term_id=b.term_id AND g.paid_ms>NEW.held_ms),0)>=NEW.max_units) THEN RAISE(ABORT,'term or credit unavailable') END;
END;
CREATE TRIGGER company_hold_no_update BEFORE UPDATE ON company_credit_holds BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
CREATE TRIGGER company_hold_no_delete BEFORE DELETE ON company_credit_holds BEGIN SELECT RAISE(ABORT,'immutable hold'); END;
-- Receipt is the single settlement event. An uncertain job remains held. Platform failures may debit zero.
CREATE TRIGGER company_paid_receipt_guard BEFORE INSERT ON company_expense_receipts BEGIN
 SELECT CASE WHEN NEW.bucket='free' AND EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=NEW.job_id) THEN RAISE(ABORT,'paid job cannot settle as free') END;
 SELECT CASE WHEN NEW.bucket<>'free' AND NOT EXISTS(SELECT 1 FROM company_credit_holds h JOIN company_credit_terms t ON t.term_id=h.term_id WHERE h.job_id=NEW.job_id AND t.sku=NEW.bucket AND h.provider=NEW.provider AND h.rate_version=NEW.rate_version AND NEW.incurred_ms>=h.held_ms AND NEW.cost_micro_usd<=h.max_units AND NEW.debit_microcredits<=h.max_units) THEN RAISE(ABORT,'invalid paid settlement') END;
END;

-- Explicit synthetic database identity. Never apply this fixture to production.
CREATE TABLE company_finance_attestation (
 id INTEGER PRIMARY KEY CHECK(id=1),
 service TEXT NOT NULL CHECK(service='bor-company-finance-synthetic'),
 schema_version INTEGER NOT NULL CHECK(schema_version=1)
) STRICT;
INSERT INTO company_finance_attestation VALUES(1,'bor-company-finance-synthetic',1);
-- Validated server-owned fixtures only; not a payment event or grant.
CREATE TABLE company_subscription_receipt_fixture (
 order_id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL,
 receipt_ref TEXT NOT NULL UNIQUE, paid_ms INTEGER NOT NULL CHECK(paid_ms>=0),
 record_json TEXT NOT NULL CHECK(json_valid(record_json)),
 CHECK(json_extract(record_json,'$.quote.orderId') IS order_id),
 CHECK(json_extract(record_json,'$.quote.userId') IS user_id),
 CHECK(json_extract(record_json,'$.payment.reference') IS receipt_ref),
 CHECK(json_extract(record_json,'$.payment.paidAtMs') IS paid_ms)
) STRICT;
CREATE INDEX company_subscription_fixture_owner ON company_subscription_receipt_fixture(user_id,paid_ms DESC);
CREATE TRIGGER company_receipt_fixture_no_update BEFORE UPDATE ON company_subscription_receipt_fixture BEGIN SELECT RAISE(ABORT,'immutable fixture'); END;
CREATE TRIGGER company_receipt_fixture_no_delete BEFORE DELETE ON company_subscription_receipt_fixture BEGIN SELECT RAISE(ABORT,'immutable fixture'); END;
CREATE TRIGGER company_receipt_fixture_no_replace BEFORE INSERT ON company_subscription_receipt_fixture
WHEN EXISTS(SELECT 1 FROM company_subscription_receipt_fixture WHERE order_id=NEW.order_id OR receipt_ref=NEW.receipt_ref)
BEGIN SELECT RAISE(ABORT,'duplicate fixture'); END;

-- Daily cumulative reporting checkpoint, not a posted accounting journal or a statutory statement.
CREATE TABLE company_finance_daily_checkpoint (
 cutoff_ms INTEGER PRIMARY KEY CHECK(cutoff_ms>=0 AND cutoff_ms<=253402300799999 AND (cutoff_ms+25200000)%86400000=0),
 snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
 CHECK(json_extract(snapshot_json,'$.asOfMs') IS cutoff_ms),
 CHECK(json_extract(snapshot_json,'$.mode') IS 'synthetic_projection_only')
) STRICT;
CREATE TRIGGER company_checkpoint_no_update BEFORE UPDATE ON company_finance_daily_checkpoint BEGIN SELECT RAISE(ABORT,'immutable checkpoint'); END;
CREATE TRIGGER company_checkpoint_no_delete BEFORE DELETE ON company_finance_daily_checkpoint BEGIN SELECT RAISE(ABORT,'immutable checkpoint'); END;
CREATE TRIGGER company_checkpoint_no_replace BEFORE INSERT ON company_finance_daily_checkpoint
WHEN EXISTS(SELECT 1 FROM company_finance_daily_checkpoint WHERE cutoff_ms=NEW.cutoff_ms)
BEGIN SELECT CASE WHEN EXISTS(SELECT 1 FROM company_finance_daily_checkpoint WHERE cutoff_ms=NEW.cutoff_ms AND snapshot_json=NEW.snapshot_json)
 THEN RAISE(IGNORE) ELSE RAISE(ABORT,'checkpoint changed: reconciliation required') END; END;

-- Synthetic checkpoint journal only. Not a production migration or statutory ledger.
-- First checkpoint posts cumulative opening-to-date figures; subsequent days post deltas.
CREATE VIEW company_checkpoint_metrics AS
SELECT c.cutoff_ms,j.key AS metric,CAST(j.value AS INTEGER) AS units
FROM company_finance_daily_checkpoint c,json_each(c.snapshot_json) j
WHERE j.key IN ('collectedMicroUsd','earnedMicroUsd','freeMicroUsd','basicMicroUsd','proMicroUsd');

CREATE TABLE company_checkpoint_journal (
 cutoff_ms INTEGER NOT NULL REFERENCES company_finance_daily_checkpoint(cutoff_ms),
 metric TEXT NOT NULL,
 debit_account TEXT NOT NULL,
 credit_account TEXT NOT NULL,
 micro_usd INTEGER NOT NULL CHECK(micro_usd BETWEEN 1 AND 1000000000000000),
 PRIMARY KEY(cutoff_ms,metric),
 CHECK((metric='collectedMicroUsd' AND debit_account='payment_clearing' AND credit_account='deferred_subscription_revenue') OR
       (metric='earnedMicroUsd' AND debit_account='deferred_subscription_revenue' AND credit_account='subscription_revenue') OR
       (metric IN ('freeMicroUsd','basicMicroUsd','proMicroUsd') AND debit_account='provider_expense_'||substr(metric,1,length(metric)-8) AND credit_account='provider_payable'))
) STRICT;
CREATE TRIGGER company_checkpoint_validate BEFORE INSERT ON company_finance_daily_checkpoint
WHEN NOT EXISTS(SELECT 1 FROM company_finance_daily_checkpoint WHERE cutoff_ms=NEW.cutoff_ms)
BEGIN
 SELECT CASE WHEN json_extract(NEW.snapshot_json,'$.dataThroughMs') IS NOT NEW.cutoff_ms-1
 OR (SELECT count(*) FROM json_each(NEW.snapshot_json) WHERE key IN ('collectedMicroUsd','earnedMicroUsd','deferredMicroUsd','freeMicroUsd','basicMicroUsd','proMicroUsd'))<>6
 OR (SELECT count(DISTINCT key) FROM json_each(NEW.snapshot_json) WHERE key IN ('collectedMicroUsd','earnedMicroUsd','deferredMicroUsd','freeMicroUsd','basicMicroUsd','proMicroUsd'))<>6
 OR EXISTS(SELECT 1 FROM json_each(NEW.snapshot_json) WHERE key IN ('collectedMicroUsd','earnedMicroUsd','deferredMicroUsd','freeMicroUsd','basicMicroUsd','proMicroUsd') AND (type<>'text' OR value<>printf('%lld',CAST(value AS INTEGER)) OR CAST(value AS INTEGER) NOT BETWEEN 0 AND 1000000000000000))
 OR CAST(json_extract(NEW.snapshot_json,'$.collectedMicroUsd') AS INTEGER)<>CAST(json_extract(NEW.snapshot_json,'$.earnedMicroUsd') AS INTEGER)+CAST(json_extract(NEW.snapshot_json,'$.deferredMicroUsd') AS INTEGER)
 THEN RAISE(ABORT,'invalid checkpoint totals') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_finance_daily_checkpoint)
 AND NEW.cutoff_ms<>(SELECT max(cutoff_ms)+86400000 FROM company_finance_daily_checkpoint)
 THEN RAISE(ABORT,'checkpoint gap or out of order') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_checkpoint_metrics m WHERE m.cutoff_ms=NEW.cutoff_ms-86400000 AND CAST(json_extract(NEW.snapshot_json,'$.'||m.metric) AS INTEGER)<m.units)
 THEN RAISE(ABORT,'cumulative decrease: reconciliation required') END;
END;
CREATE VIEW company_checkpoint_deltas AS
SELECT m.cutoff_ms,m.metric,m.units-coalesce(p.units,0) AS micro_usd,
 CASE m.metric WHEN 'collectedMicroUsd' THEN 'payment_clearing' WHEN 'earnedMicroUsd' THEN 'deferred_subscription_revenue' ELSE 'provider_expense_'||substr(m.metric,1,length(m.metric)-8) END AS debit_account,
 CASE m.metric WHEN 'collectedMicroUsd' THEN 'deferred_subscription_revenue' WHEN 'earnedMicroUsd' THEN 'subscription_revenue' ELSE 'provider_payable' END AS credit_account
FROM company_checkpoint_metrics m LEFT JOIN company_checkpoint_metrics p ON p.cutoff_ms=m.cutoff_ms-86400000 AND p.metric=m.metric;
CREATE TRIGGER company_checkpoint_journal_guard BEFORE INSERT ON company_checkpoint_journal
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_checkpoint_journal WHERE cutoff_ms=NEW.cutoff_ms AND metric=NEW.metric)
 OR NOT EXISTS(SELECT 1 FROM company_checkpoint_deltas WHERE cutoff_ms=NEW.cutoff_ms AND metric=NEW.metric AND micro_usd=NEW.micro_usd AND debit_account=NEW.debit_account AND credit_account=NEW.credit_account)
 THEN RAISE(ABORT,'invalid journal posting') END;
END;
CREATE TRIGGER company_checkpoint_journal_no_update BEFORE UPDATE ON company_checkpoint_journal BEGIN SELECT RAISE(ABORT,'immutable journal'); END;
CREATE TRIGGER company_checkpoint_journal_no_delete BEFORE DELETE ON company_checkpoint_journal BEGIN SELECT RAISE(ABORT,'immutable journal'); END;
CREATE TRIGGER company_checkpoint_post AFTER INSERT ON company_finance_daily_checkpoint BEGIN
 INSERT INTO company_checkpoint_journal(cutoff_ms,metric,debit_account,credit_account,micro_usd)
 SELECT cutoff_ms,metric,debit_account,credit_account,micro_usd FROM company_checkpoint_deltas WHERE cutoff_ms=NEW.cutoff_ms AND micro_usd>0;
END;
CREATE VIEW company_checkpoint_trial_balance AS
SELECT account,sum(debit_micro_usd) AS debit_micro_usd,sum(credit_micro_usd) AS credit_micro_usd
FROM (SELECT debit_account AS account,micro_usd AS debit_micro_usd,0 AS credit_micro_usd FROM company_checkpoint_journal
 UNION ALL SELECT credit_account,0,micro_usd FROM company_checkpoint_journal) GROUP BY account;

CREATE TRIGGER company_subscription_topup_guard BEFORE INSERT ON company_subscription_receipt_fixture
WHEN EXISTS(SELECT 1 FROM company_topup_grant_fixture WHERE order_id=NEW.order_id OR receipt_ref=NEW.receipt_ref)
BEGIN SELECT RAISE(ABORT,'topup reference already used'); END;
