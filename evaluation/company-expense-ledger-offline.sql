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
CREATE VIEW company_credit_balance AS
SELECT t.term_id,t.user_id,t.sku,t.starts_ms,t.ends_ms,t.grant_units,
 COALESCE(SUM(CASE WHEN r.job_id IS NULL THEN h.max_units ELSE 0 END),0) AS held_units,
 COALESCE(SUM(r.debit_microcredits),0) AS spent_units,
 t.grant_units-COALESCE(SUM(CASE WHEN r.job_id IS NULL THEN h.max_units ELSE r.debit_microcredits END),0) AS remaining_units
FROM company_credit_terms t LEFT JOIN company_credit_holds h ON h.term_id=t.term_id
 LEFT JOIN company_expense_receipts r ON r.job_id=h.job_id GROUP BY t.term_id;
CREATE TRIGGER company_hold_guard BEFORE INSERT ON company_credit_holds BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_credit_holds WHERE job_id=NEW.job_id) OR EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=NEW.job_id) THEN RAISE(ABORT,'duplicate job') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_credit_balance b WHERE b.term_id=NEW.term_id AND b.user_id=NEW.user_id AND NEW.held_ms>=b.starts_ms AND NEW.held_ms<b.ends_ms AND b.remaining_units>=NEW.max_units) THEN RAISE(ABORT,'term or credit unavailable') END;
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
