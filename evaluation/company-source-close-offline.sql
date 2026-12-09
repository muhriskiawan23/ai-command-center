-- Optional synthetic-only extension. Install after source journal, in one transaction.
-- Trusted fixture input only; no production accounting or merchant verification.
CREATE TABLE company_source_close_version(id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
CREATE TRIGGER company_source_close_fresh BEFORE INSERT ON company_source_close_version BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_close_version)
 OR NOT EXISTS(SELECT 1 FROM company_source_journal_version WHERE id=1)
 OR EXISTS(SELECT 1 FROM company_subscription_receipt_fixture)
 OR EXISTS(SELECT 1 FROM company_source_journal)
 OR EXISTS(SELECT 1 FROM company_cash_movement_fixture)
 OR EXISTS(SELECT 1 FROM company_expense_receipts)
 THEN RAISE(ABORT,'fresh source close required') END;
END;
INSERT INTO company_source_close_version VALUES(1);
CREATE TRIGGER company_source_close_version_update BEFORE UPDATE ON company_source_close_version BEGIN SELECT RAISE(ABORT,'immutable version'); END;
CREATE TRIGGER company_source_close_version_delete BEFORE DELETE ON company_source_close_version BEGIN SELECT RAISE(ABORT,'immutable version'); END;
-- Bounded synthetic quote fields; the offline caller must also validate the full
-- original quote via projectSubscriptionFinance before admitting a fixture.
CREATE TRIGGER company_source_subscription_guard BEFORE INSERT ON company_subscription_receipt_fixture BEGIN
 SELECT CASE WHEN json_extract(NEW.record_json,'$.payment.source') IS NOT 'synthetic_merchant_fixture'
 OR json_extract(NEW.record_json,'$.payment.status') IS NOT 'settled'
 OR json_extract(NEW.record_json,'$.payment.currency') IS NOT 'IDR'
 OR json_extract(NEW.record_json,'$.payment.orderId') IS NOT NEW.order_id
 OR json_extract(NEW.record_json,'$.payment.amountIdr') IS NOT json_extract(NEW.record_json,'$.quote.amountIdr')
 OR json_type(NEW.record_json,'$.quote.plan.priceMicroUsd') IS NOT 'text'
 OR json_extract(NEW.record_json,'$.quote.plan.priceMicroUsd') IS NOT printf('%lld',CAST(json_extract(NEW.record_json,'$.quote.plan.priceMicroUsd') AS INTEGER))
 OR CAST(json_extract(NEW.record_json,'$.quote.plan.priceMicroUsd') AS INTEGER) NOT BETWEEN 1 AND 1000000000
 OR json_type(NEW.record_json,'$.term.startMs') IS NOT 'integer'
 OR json_type(NEW.record_json,'$.term.endMs') IS NOT 'integer'
 OR json_extract(NEW.record_json,'$.term.startMs')<NEW.paid_ms
 OR json_extract(NEW.record_json,'$.term.endMs')>253402300799999
 OR json_extract(NEW.record_json,'$.term.endMs')-json_extract(NEW.record_json,'$.term.startMs') NOT BETWEEN 1 AND 2764800000
 THEN RAISE(ABORT,'invalid synthetic subscription source') END;
END;
CREATE VIEW company_source_subscription_terms AS
SELECT order_id,paid_ms,CAST(json_extract(record_json,'$.quote.plan.priceMicroUsd') AS INTEGER) AS gross,
 json_extract(record_json,'$.term.startMs') AS starts_ms,json_extract(record_json,'$.term.endMs') AS ends_ms
FROM company_subscription_receipt_fixture;
-- Half-open Jakarta calendar month. Recognition is cumulative at the end
-- boundary, with only the incremental difference posted on its last ms.
CREATE TABLE company_source_period_close (
 start_ms INTEGER PRIMARY KEY CHECK(start_ms>=1),
 end_ms INTEGER NOT NULL UNIQUE CHECK(end_ms>start_ms AND end_ms<=253402300799999)
) STRICT;
CREATE VIEW company_source_recognition_due AS
WITH totals AS (
 SELECT c.end_ms,t.order_id,t.gross*max(0,min(c.end_ms,t.ends_ms)-t.starts_ms)/(t.ends_ms-t.starts_ms) AS cumulative,
 t.gross*max(0,min(c.start_ms,t.ends_ms)-t.starts_ms)/(t.ends_ms-t.starts_ms) AS opening
 FROM company_source_period_close c JOIN company_source_subscription_terms t ON t.paid_ms<c.end_ms
)
SELECT end_ms,order_id,cumulative-opening AS micro_usd FROM totals WHERE cumulative>opening;
DROP VIEW company_source_journal_expected;
CREATE VIEW company_source_journal_expected AS
SELECT json_array('cash',reference) AS source_key,incurred_ms AS occurred_ms,
 CASE kind WHEN 'provider_payment' THEN '2200' ELSE '1100' END AS debit_account,
 CASE kind WHEN 'capital' THEN '3100' WHEN 'merchant_settlement' THEN '1120' ELSE '1100' END AS credit_account,micro_usd
FROM company_cash_movement_fixture
UNION ALL SELECT json_array('expense',provider,receipt_id),incurred_ms,'5100','2200',cost_micro_usd FROM company_expense_receipts WHERE cost_micro_usd>0
UNION ALL SELECT json_array('reversal',r.reference),r.occurred_ms,j.credit_account,j.debit_account,j.micro_usd FROM company_source_reversal_fixture r JOIN company_source_journal j ON j.source_key=r.original_key
UNION ALL SELECT json_array('subscription',order_id),paid_ms,'1120','2100',gross FROM company_source_subscription_terms
UNION ALL SELECT json_array('recognition',order_id,end_ms),end_ms-1,'2100','4100',micro_usd FROM company_source_recognition_due;
CREATE TRIGGER company_source_post_subscription AFTER INSERT ON company_subscription_receipt_fixture BEGIN
 INSERT INTO company_source_journal SELECT * FROM company_source_journal_expected WHERE source_key=json_array('subscription',NEW.order_id);
END;
-- A closed period cannot be changed. Late synthetic sources require a separate
-- reconciliation workflow; no rejection policy for real incurred costs is implied.
CREATE TRIGGER company_source_closed_subscription BEFORE INSERT ON company_subscription_receipt_fixture WHEN NEW.paid_ms<(SELECT max(end_ms) FROM company_source_period_close) BEGIN SELECT RAISE(ABORT,'closed period source'); END;
CREATE TRIGGER company_source_closed_cash BEFORE INSERT ON company_cash_movement_fixture WHEN NEW.incurred_ms<(SELECT max(end_ms) FROM company_source_period_close) BEGIN SELECT RAISE(ABORT,'closed period source'); END;
CREATE TRIGGER company_source_closed_expense BEFORE INSERT ON company_expense_receipts WHEN NEW.incurred_ms<(SELECT max(end_ms) FROM company_source_period_close) AND NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.provider=NEW.provider AND r.receipt_id=NEW.receipt_id AND r.job_id=NEW.job_id AND r.bucket=NEW.bucket AND r.rate_version=NEW.rate_version AND r.incurred_ms=NEW.incurred_ms AND r.cost_micro_usd=NEW.cost_micro_usd AND r.debit_microcredits=NEW.debit_microcredits) BEGIN SELECT RAISE(ABORT,'closed period source'); END;
CREATE TRIGGER company_source_closed_reversal BEFORE INSERT ON company_source_reversal_fixture WHEN NEW.occurred_ms<(SELECT max(end_ms) FROM company_source_period_close) BEGIN SELECT RAISE(ABORT,'closed period source'); END;
CREATE TABLE company_source_close_balance (
 end_ms INTEGER NOT NULL REFERENCES company_source_period_close(end_ms),
 account TEXT NOT NULL CHECK(account IN ('1100','1120','2100','2200','3100','4100','5100')),
 debit INTEGER NOT NULL CHECK(debit>=0),credit INTEGER NOT NULL CHECK(credit>=0),
 PRIMARY KEY(end_ms,account)
) STRICT;
CREATE VIEW company_source_close_expected AS
SELECT c.end_ms,a.account,
 COALESCE(SUM(l.debit),0) AS debit,COALESCE(SUM(l.credit),0) AS credit
FROM company_source_period_close c CROSS JOIN (SELECT '1100' account UNION ALL SELECT '1120' UNION ALL SELECT '2100' UNION ALL SELECT '2200' UNION ALL SELECT '3100' UNION ALL SELECT '4100' UNION ALL SELECT '5100') a
LEFT JOIN company_source_journal_legs l ON l.account=a.account AND l.occurred_ms<c.end_ms
GROUP BY c.end_ms,a.account;
CREATE VIEW company_source_close_missing AS SELECT * FROM company_source_close_expected EXCEPT SELECT * FROM company_source_close_balance;
CREATE VIEW company_source_close_extra AS SELECT * FROM company_source_close_balance EXCEPT SELECT * FROM company_source_close_expected;
CREATE TRIGGER company_source_close_balance_guard BEFORE INSERT ON company_source_close_balance BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_close_balance WHERE end_ms=NEW.end_ms AND account=NEW.account)
 OR NOT EXISTS(SELECT 1 FROM company_source_close_expected e WHERE e.end_ms=NEW.end_ms AND e.account=NEW.account AND e.debit=NEW.debit AND e.credit=NEW.credit)
 THEN RAISE(ABORT,'invalid close balance') END;
END;
CREATE TRIGGER company_source_close_balance_update BEFORE UPDATE ON company_source_close_balance BEGIN SELECT RAISE(ABORT,'immutable close balance'); END;
CREATE TRIGGER company_source_close_balance_delete BEFORE DELETE ON company_source_close_balance BEGIN SELECT RAISE(ABORT,'immutable close balance'); END;
CREATE TRIGGER company_source_period_guard BEFORE INSERT ON company_source_period_close BEGIN
 SELECT CASE WHEN NEW.start_ms%1000<>0 OR NEW.end_ms%1000<>0
 OR strftime('%d %H:%M:%S',(NEW.start_ms+25200000)/1000,'unixepoch') IS NOT '01 00:00:00'
 OR unixepoch((NEW.start_ms+25200000)/1000,'unixepoch','+1 month')*1000-25200000 IS NOT NEW.end_ms
 OR EXISTS(SELECT 1 FROM company_source_period_close WHERE start_ms=NEW.start_ms OR end_ms=NEW.end_ms)
 OR (EXISTS(SELECT 1 FROM company_source_period_close) AND NEW.start_ms IS NOT (SELECT max(end_ms) FROM company_source_period_close))
 OR (NOT EXISTS(SELECT 1 FROM company_source_period_close) AND EXISTS(SELECT 1 FROM company_source_journal WHERE occurred_ms<NEW.start_ms))
 OR EXISTS(SELECT 1 FROM company_source_journal_mismatch) OR EXISTS(SELECT 1 FROM company_source_journal_unexpected)
 OR EXISTS(SELECT 1 FROM company_source_close_missing) OR EXISTS(SELECT 1 FROM company_source_close_extra)
 THEN RAISE(ABORT,'invalid period or reconciliation required') END;
END;
CREATE TRIGGER company_source_period_update BEFORE UPDATE ON company_source_period_close BEGIN SELECT RAISE(ABORT,'immutable period'); END;
CREATE TRIGGER company_source_period_delete BEFORE DELETE ON company_source_period_close BEGIN SELECT RAISE(ABORT,'immutable period'); END;
CREATE TRIGGER company_source_period_post AFTER INSERT ON company_source_period_close BEGIN
 INSERT INTO company_source_journal SELECT * FROM company_source_journal_expected WHERE json_extract(source_key,'$[0]')='recognition' AND json_extract(source_key,'$[2]')=NEW.end_ms;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_source_journal_mismatch) OR EXISTS(SELECT 1 FROM company_source_journal_unexpected) THEN RAISE(ABORT,'close journal mismatch') END;
 INSERT INTO company_source_close_balance SELECT * FROM company_source_close_expected WHERE end_ms=NEW.end_ms;
 SELECT CASE WHEN (SELECT count(*) FROM company_source_close_balance WHERE end_ms=NEW.end_ms)<>7
 OR (SELECT sum(debit)-sum(credit) FROM company_source_close_balance WHERE end_ms=NEW.end_ms)<>0
 THEN RAISE(ABORT,'unbalanced close') END;
END;
