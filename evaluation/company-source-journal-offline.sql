-- Synthetic-only source journal, after expense ledger and cash movement fixtures.
-- Apply as one transaction on a fresh disposable database. No production migration.
-- Subscription receipts/recognition and other expense types are NOT covered yet.
CREATE TABLE company_source_journal_version (
 id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL CHECK(version=1)
) STRICT;
CREATE TRIGGER company_source_journal_fresh BEFORE INSERT ON company_source_journal_version BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_journal_version)
 OR NOT EXISTS(SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1)
 OR EXISTS(SELECT 1 FROM company_cash_movement_fixture)
 OR EXISTS(SELECT 1 FROM company_expense_receipts)
 THEN RAISE(ABORT,'fresh synthetic source journal required') END;
END;
INSERT INTO company_source_journal_version VALUES(1,1);
CREATE TRIGGER company_source_journal_version_update BEFORE UPDATE ON company_source_journal_version BEGIN SELECT RAISE(ABORT,'immutable version'); END;
CREATE TRIGGER company_source_journal_version_delete BEFORE DELETE ON company_source_journal_version BEGIN SELECT RAISE(ABORT,'immutable version'); END;
-- One row carries both legs: no intermediate unbalanced journal state.
CREATE TABLE company_source_journal (
 source_key TEXT PRIMARY KEY NOT NULL,
 occurred_ms INTEGER NOT NULL CHECK(occurred_ms BETWEEN 0 AND 253402300799999),
 debit_account TEXT NOT NULL CHECK(debit_account IN ('1100','1120','2100','2200','3100','4100','5100')),
 credit_account TEXT NOT NULL CHECK(credit_account IN ('1100','1120','2100','2200','3100','4100','5100')),
 micro_usd INTEGER NOT NULL CHECK(micro_usd BETWEEN 1 AND 1000000000000),
 CHECK(debit_account<>credit_account)
) STRICT;
CREATE TABLE company_source_reversal_fixture (
 reference TEXT PRIMARY KEY NOT NULL CHECK(length(reference) BETWEEN 1 AND 128),
 original_key TEXT NOT NULL UNIQUE REFERENCES company_source_journal(source_key),
 occurred_ms INTEGER NOT NULL CHECK(occurred_ms BETWEEN 0 AND 253402300799999),
 reason TEXT NOT NULL CHECK(reason='synthetic_accounting_correction')
) STRICT;
-- A reversal is a separate synthetic accounting event, not a refund or
-- change to provider expense, cash evidence, credit balance or funding cap.
CREATE VIEW company_source_journal_expected AS
SELECT json_array('cash',reference) AS source_key,incurred_ms AS occurred_ms,
 CASE kind WHEN 'provider_payment' THEN '2200' ELSE '1100' END AS debit_account,
 CASE kind WHEN 'capital' THEN '3100' WHEN 'merchant_settlement' THEN '1120' ELSE '1100' END AS credit_account,micro_usd
FROM company_cash_movement_fixture
UNION ALL SELECT json_array('expense',provider,receipt_id),incurred_ms,'5100','2200',cost_micro_usd
FROM company_expense_receipts WHERE cost_micro_usd>0
UNION ALL SELECT json_array('reversal',r.reference),r.occurred_ms,j.credit_account,j.debit_account,j.micro_usd
FROM company_source_reversal_fixture r JOIN company_source_journal j ON j.source_key=r.original_key;
CREATE TRIGGER company_source_journal_guard BEFORE INSERT ON company_source_journal BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_journal WHERE source_key=NEW.source_key)
 OR NOT EXISTS(SELECT 1 FROM company_source_journal_expected e WHERE e.source_key=NEW.source_key AND e.occurred_ms=NEW.occurred_ms AND e.debit_account=NEW.debit_account AND e.credit_account=NEW.credit_account AND e.micro_usd=NEW.micro_usd)
 THEN RAISE(ABORT,'invalid source journal posting') END;
END;
CREATE TRIGGER company_source_journal_update BEFORE UPDATE ON company_source_journal BEGIN SELECT RAISE(ABORT,'immutable source journal'); END;
CREATE TRIGGER company_source_journal_delete BEFORE DELETE ON company_source_journal BEGIN SELECT RAISE(ABORT,'immutable source journal'); END;
CREATE TRIGGER company_source_reversal_guard BEFORE INSERT ON company_source_reversal_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_reversal_fixture WHERE reference=NEW.reference OR original_key=NEW.original_key)
 OR NOT EXISTS(SELECT 1 FROM company_source_journal j WHERE j.source_key=NEW.original_key AND json_extract(j.source_key,'$[0]') IN ('cash','expense') AND j.occurred_ms<=NEW.occurred_ms)
 THEN RAISE(ABORT,'invalid synthetic reversal') END;
END;
CREATE TRIGGER company_source_reversal_update BEFORE UPDATE ON company_source_reversal_fixture BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER company_source_reversal_delete BEFORE DELETE ON company_source_reversal_fixture BEGIN SELECT RAISE(ABORT,'immutable reversal'); END;
CREATE TRIGGER company_source_post_cash AFTER INSERT ON company_cash_movement_fixture BEGIN
 INSERT INTO company_source_journal SELECT * FROM company_source_journal_expected WHERE source_key=json_array('cash',NEW.reference);
END;
CREATE TRIGGER company_source_post_expense AFTER INSERT ON company_expense_receipts WHEN NEW.cost_micro_usd>0 BEGIN
 INSERT INTO company_source_journal SELECT * FROM company_source_journal_expected WHERE source_key=json_array('expense',NEW.provider,NEW.receipt_id);
END;
CREATE TRIGGER company_source_post_reversal AFTER INSERT ON company_source_reversal_fixture BEGIN
 INSERT INTO company_source_journal SELECT * FROM company_source_journal_expected WHERE source_key=json_array('reversal',NEW.reference);
END;
-- Reconciliation checks both directions, even if a posting trigger was lost.
CREATE VIEW company_source_journal_mismatch AS
SELECT * FROM company_source_journal_expected EXCEPT SELECT * FROM company_source_journal;
CREATE VIEW company_source_journal_unexpected AS
SELECT * FROM company_source_journal EXCEPT SELECT * FROM company_source_journal_expected;
CREATE VIEW company_source_journal_legs AS
SELECT source_key,occurred_ms,debit_account AS account,micro_usd AS debit,0 AS credit FROM company_source_journal
UNION ALL SELECT source_key,occurred_ms,credit_account,0,micro_usd FROM company_source_journal;
