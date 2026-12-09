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
