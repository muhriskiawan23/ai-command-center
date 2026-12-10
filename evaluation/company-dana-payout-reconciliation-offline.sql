-- Evaluation only: one synthetic payout per posted order; no bank or cash attestation.
CREATE TABLE company_dana_payout_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_offline_posting(invoice_id),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL, provider_ref TEXT NOT NULL,
 payout_ref TEXT NOT NULL UNIQUE CHECK(length(payout_ref) BETWEEN 1 AND 128 AND payout_ref NOT GLOB '*[^A-Za-z0-9:_-]*'),
 gross_idr INTEGER NOT NULL CHECK(gross_idr BETWEEN 1 AND 1000000000),
 fee_idr INTEGER NOT NULL CHECK(fee_idr BETWEEN 0 AND 1000000000),
 tax_idr INTEGER NOT NULL CHECK(tax_idr BETWEEN 0 AND 1000000000),
 net_idr INTEGER NOT NULL CHECK(net_idr>0 AND net_idr=gross_idr-fee_idr-tax_idr),
 settled_ms INTEGER NOT NULL CHECK(settled_ms>=0),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN settled_ms AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_gateway_statement')
) STRICT;
CREATE TRIGGER company_dana_payout_guard BEFORE INSERT ON company_dana_payout_fixture BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_offline_posting p JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id JOIN company_dana_margin_fixture m ON m.order_id=p.invoice_id WHERE p.invoice_id=NEW.order_id AND s.merchant_id=NEW.merchant_id AND s.client_id=NEW.client_id AND s.provider_reference=NEW.provider_ref AND s.amount_idr=NEW.gross_idr AND NEW.settled_ms>=p.posted_ms AND NEW.observed_ms>=NEW.settled_ms) THEN RAISE(ABORT,'payout scope mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_payout_fixture g WHERE g.order_id=NEW.order_id OR g.payout_ref=NEW.payout_ref) THEN CASE WHEN EXISTS(SELECT 1 FROM company_dana_payout_fixture g WHERE g.order_id=NEW.order_id AND g.merchant_id=NEW.merchant_id AND g.client_id=NEW.client_id AND g.provider_ref=NEW.provider_ref AND g.payout_ref=NEW.payout_ref AND g.gross_idr=NEW.gross_idr AND g.fee_idr=NEW.fee_idr AND g.tax_idr=NEW.tax_idr AND g.net_idr=NEW.net_idr AND g.settled_ms=NEW.settled_ms AND g.observed_ms=NEW.observed_ms AND g.source=NEW.source) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'payout conflict') END END;
END;
CREATE TRIGGER company_dana_payout_no_update BEFORE UPDATE ON company_dana_payout_fixture BEGIN SELECT RAISE(ABORT,'immutable payout'); END;
CREATE TRIGGER company_dana_payout_no_delete BEFORE DELETE ON company_dana_payout_fixture BEGIN SELECT RAISE(ABORT,'retained payout'); END;
CREATE TABLE company_dana_bank_line_fixture (
 payout_ref TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_payout_fixture(payout_ref),
 bank_alias TEXT NOT NULL CHECK(length(bank_alias) BETWEEN 1 AND 64 AND bank_alias NOT GLOB '*[^A-Za-z0-9:_-]*'),
 line_ref TEXT NOT NULL CHECK(length(line_ref) BETWEEN 1 AND 128 AND line_ref NOT GLOB '*[^A-Za-z0-9:_-]*'),
 net_idr INTEGER NOT NULL CHECK(net_idr BETWEEN 1 AND 1000000000),
 booked_ms INTEGER NOT NULL CHECK(booked_ms>=0),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN booked_ms AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_bank_statement'),
 UNIQUE(bank_alias,line_ref)
) STRICT;
CREATE TRIGGER company_dana_bank_line_guard BEFORE INSERT ON company_dana_bank_line_fixture BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_payout_fixture g WHERE g.payout_ref=NEW.payout_ref AND NEW.booked_ms>=g.settled_ms AND NEW.observed_ms>=g.observed_ms AND NEW.observed_ms>=NEW.booked_ms) THEN RAISE(ABORT,'bank line scope mismatch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_bank_line_fixture b WHERE b.payout_ref=NEW.payout_ref OR (b.bank_alias=NEW.bank_alias AND b.line_ref=NEW.line_ref)) THEN CASE WHEN EXISTS(SELECT 1 FROM company_dana_bank_line_fixture b WHERE b.payout_ref=NEW.payout_ref AND b.bank_alias=NEW.bank_alias AND b.line_ref=NEW.line_ref AND b.net_idr=NEW.net_idr AND b.booked_ms=NEW.booked_ms AND b.observed_ms=NEW.observed_ms AND b.source=NEW.source) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'bank line conflict') END END;
END;
CREATE TRIGGER company_dana_bank_line_no_update BEFORE UPDATE ON company_dana_bank_line_fixture BEGIN SELECT RAISE(ABORT,'immutable bank line'); END;
CREATE TRIGGER company_dana_bank_line_no_delete BEFORE DELETE ON company_dana_bank_line_fixture BEGIN SELECT RAISE(ABORT,'retained bank line'); END;
CREATE VIEW company_dana_payout_review AS
 SELECT p.invoice_id,g.payout_ref,g.gross_idr,g.fee_idr,g.tax_idr,g.net_idr AS gateway_net_idr,b.net_idr AS bank_net_idr,
 b.net_idr-g.net_idr AS bank_variance_idr,
 g.fee_idr+g.tax_idr-m.fee_idr-m.fee_tax_idr AS fee_variance_idr,
 m.planned_contribution_idr-(g.fee_idr+g.tax_idr-m.fee_idr-m.fee_tax_idr) AS revised_stress_contribution_idr,
 CASE WHEN r.invoice_id IS NOT NULL THEN 'refund_review' WHEN g.order_id IS NULL THEN 'awaiting_gateway' WHEN b.payout_ref IS NULL THEN 'awaiting_bank' WHEN b.net_idr<>g.net_idr THEN 'amount_mismatch' ELSE 'synthetic_match' END AS disposition,
 0 AS bank_cash_verified,0 AS actual_fee_verified,0 AS accounting_posted,0 AS commercial_entitlement
 FROM company_dana_offline_posting p JOIN company_dana_margin_projection m ON m.order_id=p.invoice_id
 LEFT JOIN company_dana_payout_fixture g ON g.order_id=p.invoice_id LEFT JOIN company_dana_bank_line_fixture b ON b.payout_ref=g.payout_ref LEFT JOIN dana_sandbox_refund_claims r ON r.invoice_id=p.invoice_id;
