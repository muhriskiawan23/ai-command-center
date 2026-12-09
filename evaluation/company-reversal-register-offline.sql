-- Local synthetic proposal register only, never an actual posted ledger.
CREATE VIEW company_reversal_expected_correction AS
SELECT r.order_id,r.user_id,r.reversal_ref,r.observed_ms,i.price_micro_usd AS gross_micro_usd,
 i.price_micro_usd*max(0,min(r.observed_ms,t.ends_ms)-t.starts_ms)/(t.ends_ms-t.starts_ms) AS earned_micro_usd
FROM company_official_reversal_fixture r JOIN company_official_invoice_fixture i ON i.order_id=r.order_id AND i.user_id=r.user_id
 JOIN company_credit_terms t ON t.order_id=r.order_id AND t.user_id=r.user_id;
CREATE TABLE company_reversal_correction_register (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_official_reversal_fixture(order_id),
 user_id TEXT NOT NULL,reversal_ref TEXT NOT NULL UNIQUE,effective_ms INTEGER NOT NULL,
 gross_micro_usd INTEGER NOT NULL CHECK(gross_micro_usd>0),
 earned_micro_usd INTEGER NOT NULL CHECK(earned_micro_usd>=0),
 deferred_micro_usd INTEGER NOT NULL CHECK(deferred_micro_usd>=0),
 CHECK(gross_micro_usd=earned_micro_usd+deferred_micro_usd)
) STRICT;
CREATE TRIGGER company_correction_guard BEFORE INSERT ON company_reversal_correction_register
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_reversal_expected_correction e WHERE e.order_id=NEW.order_id AND e.user_id=NEW.user_id AND e.reversal_ref=NEW.reversal_ref AND e.observed_ms=NEW.effective_ms AND e.gross_micro_usd=NEW.gross_micro_usd AND e.earned_micro_usd=NEW.earned_micro_usd AND e.gross_micro_usd-e.earned_micro_usd=NEW.deferred_micro_usd) THEN RAISE(ABORT,'correction basis mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_reversal_correction_register WHERE order_id=NEW.order_id OR reversal_ref=NEW.reversal_ref)
 THEN CASE WHEN EXISTS(SELECT 1 FROM company_reversal_correction_register WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND reversal_ref=NEW.reversal_ref AND effective_ms=NEW.effective_ms AND gross_micro_usd=NEW.gross_micro_usd AND earned_micro_usd=NEW.earned_micro_usd AND deferred_micro_usd=NEW.deferred_micro_usd) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'correction replay conflict') END END;
END;
CREATE TRIGGER company_correction_no_update BEFORE UPDATE ON company_reversal_correction_register BEGIN SELECT RAISE(ABORT,'immutable correction proposal'); END;
CREATE TRIGGER company_correction_no_delete BEFORE DELETE ON company_reversal_correction_register BEGIN SELECT RAISE(ABORT,'retained correction proposal'); END;
CREATE VIEW company_reversal_proposed_journal AS
SELECT order_id,'deferred_subscription_revenue' AS account,deferred_micro_usd AS debit_micro_usd,0 AS credit_micro_usd FROM company_reversal_correction_register WHERE deferred_micro_usd>0
UNION ALL SELECT order_id,'subscription_revenue_reversal',earned_micro_usd,0 FROM company_reversal_correction_register WHERE earned_micro_usd>0
UNION ALL SELECT order_id,'reversal_clearing_review',0,gross_micro_usd FROM company_reversal_correction_register;