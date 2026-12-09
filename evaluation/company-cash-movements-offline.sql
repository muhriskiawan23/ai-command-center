-- Optional synthetic-only cash movement fixture. Never use for real bank data.
CREATE TABLE company_cash_movement_fixture (
 reference TEXT PRIMARY KEY NOT NULL CHECK(length(reference) BETWEEN 1 AND 128),
 incurred_ms INTEGER NOT NULL CHECK(incurred_ms BETWEEN 0 AND 253402300799999),
 kind TEXT NOT NULL CHECK(kind IN ('capital','merchant_settlement','provider_payment')),
 micro_usd INTEGER NOT NULL CHECK(micro_usd BETWEEN 1 AND 1000000000000)
) STRICT;
CREATE TRIGGER company_cash_no_update BEFORE UPDATE ON company_cash_movement_fixture BEGIN SELECT RAISE(ABORT,'immutable cash movement'); END;
CREATE TRIGGER company_cash_no_delete BEFORE DELETE ON company_cash_movement_fixture BEGIN SELECT RAISE(ABORT,'immutable cash movement'); END;
CREATE TRIGGER company_cash_no_replace BEFORE INSERT ON company_cash_movement_fixture WHEN EXISTS(SELECT 1 FROM company_cash_movement_fixture WHERE reference=NEW.reference) BEGIN SELECT RAISE(ABORT,'duplicate cash movement'); END;
