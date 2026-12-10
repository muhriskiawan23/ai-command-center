-- Isolated synthetic batch review only. Load after the single-payout fixture.
CREATE TABLE company_dana_batch_fixture (
 batch_ref TEXT PRIMARY KEY NOT NULL CHECK(length(batch_ref) BETWEEN 1 AND 128 AND batch_ref NOT GLOB '*[^A-Za-z0-9:_-]*'),
 merchant_id TEXT NOT NULL, client_id TEXT NOT NULL,
 expected_count INTEGER NOT NULL CHECK(expected_count BETWEEN 2 AND 1000),
 gross_idr INTEGER NOT NULL CHECK(gross_idr BETWEEN 1 AND 1000000000000),
 fee_idr INTEGER NOT NULL CHECK(fee_idr BETWEEN 0 AND 1000000000000),
 tax_idr INTEGER NOT NULL CHECK(tax_idr BETWEEN 0 AND 1000000000000),
 net_idr INTEGER NOT NULL CHECK(net_idr>0 AND net_idr=gross_idr-fee_idr-tax_idr),
 settled_ms INTEGER NOT NULL CHECK(settled_ms>=0),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN settled_ms AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_gateway_batch')
) STRICT;
CREATE TRIGGER company_dana_batch_guard BEFORE INSERT ON company_dana_batch_fixture BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_fixture WHERE batch_ref=NEW.batch_ref) OR EXISTS(SELECT 1 FROM company_dana_payout_fixture WHERE payout_ref=NEW.batch_ref) THEN RAISE(ABORT,'batch reference conflict') END;
END;
CREATE TRIGGER company_dana_batch_no_update BEFORE UPDATE ON company_dana_batch_fixture BEGIN SELECT RAISE(ABORT,'immutable batch'); END;
CREATE TRIGGER company_dana_batch_no_delete BEFORE DELETE ON company_dana_batch_fixture BEGIN SELECT RAISE(ABORT,'retained batch'); END;
CREATE TABLE company_dana_batch_allocation (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_offline_posting(invoice_id),
 batch_ref TEXT NOT NULL REFERENCES company_dana_batch_fixture(batch_ref),
 provider_ref TEXT NOT NULL,
 gross_idr INTEGER NOT NULL CHECK(gross_idr BETWEEN 1 AND 1000000000),
 fee_idr INTEGER NOT NULL CHECK(fee_idr BETWEEN 0 AND 1000000000),
 tax_idr INTEGER NOT NULL CHECK(tax_idr BETWEEN 0 AND 1000000000),
 net_idr INTEGER NOT NULL CHECK(net_idr>0 AND net_idr=gross_idr-fee_idr-tax_idr)
) STRICT;
CREATE INDEX company_dana_batch_allocation_ref ON company_dana_batch_allocation(batch_ref);
CREATE TABLE company_dana_batch_seal (
 batch_ref TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_batch_fixture(batch_ref),
 sealed_ms INTEGER NOT NULL CHECK(sealed_ms BETWEEN 0 AND 253399708799999)
) STRICT;
CREATE TRIGGER company_dana_batch_allocation_guard BEFORE INSERT ON company_dana_batch_allocation BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_allocation WHERE order_id=NEW.order_id) OR EXISTS(SELECT 1 FROM company_dana_payout_fixture WHERE order_id=NEW.order_id) OR EXISTS(SELECT 1 FROM company_dana_batch_seal WHERE batch_ref=NEW.batch_ref) THEN RAISE(ABORT,'allocation conflict or sealed batch') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_batch_fixture h JOIN company_dana_offline_posting p ON p.invoice_id=NEW.order_id JOIN dana_offline_settlement_candidate s ON s.invoice_id=p.invoice_id JOIN company_dana_margin_fixture m ON m.order_id=p.invoice_id WHERE h.batch_ref=NEW.batch_ref AND h.merchant_id=s.merchant_id AND h.client_id=s.client_id AND s.provider_reference=NEW.provider_ref AND s.amount_idr=NEW.gross_idr AND h.settled_ms>=p.posted_ms) THEN RAISE(ABORT,'allocation scope mismatch') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_batch_fixture h WHERE h.batch_ref=NEW.batch_ref AND (SELECT count(*) FROM company_dana_batch_allocation a WHERE a.batch_ref=h.batch_ref)<h.expected_count AND NEW.gross_idr+coalesce((SELECT sum(gross_idr) FROM company_dana_batch_allocation a WHERE a.batch_ref=h.batch_ref),0)<=h.gross_idr AND NEW.fee_idr+coalesce((SELECT sum(fee_idr) FROM company_dana_batch_allocation a WHERE a.batch_ref=h.batch_ref),0)<=h.fee_idr AND NEW.tax_idr+coalesce((SELECT sum(tax_idr) FROM company_dana_batch_allocation a WHERE a.batch_ref=h.batch_ref),0)<=h.tax_idr AND NEW.net_idr+coalesce((SELECT sum(net_idr) FROM company_dana_batch_allocation a WHERE a.batch_ref=h.batch_ref),0)<=h.net_idr) THEN RAISE(ABORT,'allocation exceeds batch totals') END;
END;
CREATE TRIGGER company_dana_batch_allocation_no_update BEFORE UPDATE ON company_dana_batch_allocation BEGIN SELECT RAISE(ABORT,'immutable allocation'); END;
CREATE TRIGGER company_dana_batch_allocation_no_delete BEFORE DELETE ON company_dana_batch_allocation BEGIN SELECT RAISE(ABORT,'retained allocation'); END;
CREATE TRIGGER company_dana_batch_seal_guard BEFORE INSERT ON company_dana_batch_seal BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_batch_fixture h JOIN (SELECT batch_ref,count(*) n,sum(gross_idr) gross,sum(fee_idr) fee,sum(tax_idr) tax,sum(net_idr) net FROM company_dana_batch_allocation GROUP BY batch_ref) a ON a.batch_ref=h.batch_ref WHERE h.batch_ref=NEW.batch_ref AND NEW.sealed_ms>=h.observed_ms AND a.n=h.expected_count AND a.gross=h.gross_idr AND a.fee=h.fee_idr AND a.tax=h.tax_idr AND a.net=h.net_idr) THEN RAISE(ABORT,'incomplete or mismatched batch') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_seal WHERE batch_ref=NEW.batch_ref) THEN CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_seal WHERE batch_ref=NEW.batch_ref AND sealed_ms=NEW.sealed_ms) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'seal conflict') END END;
END;
CREATE TRIGGER company_dana_batch_seal_no_update BEFORE UPDATE ON company_dana_batch_seal BEGIN SELECT RAISE(ABORT,'immutable seal'); END;
CREATE TRIGGER company_dana_batch_seal_no_delete BEFORE DELETE ON company_dana_batch_seal BEGIN SELECT RAISE(ABORT,'retained seal'); END;
CREATE TABLE company_dana_batch_bank_fixture (
 batch_ref TEXT PRIMARY KEY NOT NULL REFERENCES company_dana_batch_seal(batch_ref),
 bank_alias TEXT NOT NULL CHECK(length(bank_alias) BETWEEN 1 AND 64 AND bank_alias NOT GLOB '*[^A-Za-z0-9:_-]*'),
 line_ref TEXT NOT NULL CHECK(length(line_ref) BETWEEN 1 AND 128 AND line_ref NOT GLOB '*[^A-Za-z0-9:_-]*'),
 net_idr INTEGER NOT NULL CHECK(net_idr BETWEEN 1 AND 1000000000000),
 booked_ms INTEGER NOT NULL CHECK(booked_ms>=0),
 observed_ms INTEGER NOT NULL CHECK(observed_ms BETWEEN booked_ms AND 253399708799999),
 source TEXT NOT NULL CHECK(source='synthetic_bank_statement'),
 UNIQUE(bank_alias,line_ref)
) STRICT;
CREATE TRIGGER company_dana_batch_bank_guard BEFORE INSERT ON company_dana_batch_bank_fixture BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM company_dana_batch_seal s JOIN company_dana_batch_fixture h ON h.batch_ref=s.batch_ref WHERE s.batch_ref=NEW.batch_ref AND NEW.booked_ms>=h.settled_ms AND NEW.observed_ms>=s.sealed_ms) OR EXISTS(SELECT 1 FROM company_dana_bank_line_fixture WHERE bank_alias=NEW.bank_alias AND line_ref=NEW.line_ref) THEN RAISE(ABORT,'batch bank scope conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_bank_fixture WHERE batch_ref=NEW.batch_ref OR (bank_alias=NEW.bank_alias AND line_ref=NEW.line_ref)) THEN CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_bank_fixture WHERE batch_ref=NEW.batch_ref AND bank_alias=NEW.bank_alias AND line_ref=NEW.line_ref AND net_idr=NEW.net_idr AND booked_ms=NEW.booked_ms AND observed_ms=NEW.observed_ms AND source=NEW.source) THEN RAISE(IGNORE) ELSE RAISE(ABORT,'batch bank conflict') END END;
END;
CREATE TRIGGER company_dana_batch_bank_no_update BEFORE UPDATE ON company_dana_batch_bank_fixture BEGIN SELECT RAISE(ABORT,'immutable batch bank line'); END;
CREATE TRIGGER company_dana_batch_bank_no_delete BEFORE DELETE ON company_dana_batch_bank_fixture BEGIN SELECT RAISE(ABORT,'retained batch bank line'); END;
-- Symmetric fences: standalone paths cannot reuse an allocated order, batch ref or bank line.
CREATE TRIGGER company_dana_single_payout_batch_fence BEFORE INSERT ON company_dana_payout_fixture WHEN EXISTS(SELECT 1 FROM company_dana_batch_allocation WHERE order_id=NEW.order_id) OR EXISTS(SELECT 1 FROM company_dana_batch_fixture WHERE batch_ref=NEW.payout_ref) BEGIN SELECT RAISE(ABORT,'batch payout conflict'); END;
CREATE TRIGGER company_dana_single_bank_batch_fence BEFORE INSERT ON company_dana_bank_line_fixture WHEN EXISTS(SELECT 1 FROM company_dana_batch_bank_fixture WHERE bank_alias=NEW.bank_alias AND line_ref=NEW.line_ref) BEGIN SELECT RAISE(ABORT,'batch bank line conflict'); END;
CREATE VIEW company_dana_batch_review AS
 SELECT h.batch_ref,h.expected_count,(SELECT count(*) FROM company_dana_batch_allocation WHERE batch_ref=h.batch_ref) AS allocated_count,h.gross_idr,h.fee_idr,h.tax_idr,h.net_idr AS gateway_net_idr,b.net_idr AS bank_net_idr,b.net_idr-h.net_idr AS bank_variance_idr,
 CASE WHEN EXISTS(SELECT 1 FROM company_dana_batch_allocation a JOIN dana_sandbox_refund_claims r ON r.invoice_id=a.order_id WHERE a.batch_ref=h.batch_ref) THEN 'refund_review' WHEN s.batch_ref IS NULL THEN 'allocation_pending' WHEN b.batch_ref IS NULL THEN 'awaiting_bank' WHEN b.net_idr<>h.net_idr THEN 'amount_mismatch' ELSE 'synthetic_match' END AS disposition,
 0 AS bank_cash_verified,0 AS actual_fee_verified,0 AS accounting_posted,0 AS commercial_entitlement
 FROM company_dana_batch_fixture h LEFT JOIN company_dana_batch_seal s ON s.batch_ref=h.batch_ref LEFT JOIN company_dana_batch_bank_fixture b ON b.batch_ref=h.batch_ref;
CREATE VIEW company_dana_batch_order_review AS
 SELECT a.order_id,a.batch_ref,a.gross_idr,a.fee_idr,a.tax_idr,a.net_idr,a.fee_idr+a.tax_idr-m.fee_idr-m.fee_tax_idr AS fee_variance_idr,m.planned_contribution_idr-(a.fee_idr+a.tax_idr-m.fee_idr-m.fee_tax_idr) AS revised_stress_contribution_idr,b.disposition,0 AS bank_cash_verified,0 AS accounting_posted,0 AS commercial_entitlement FROM company_dana_batch_allocation a JOIN company_dana_batch_review b ON b.batch_ref=a.batch_ref JOIN company_dana_margin_projection m ON m.order_id=a.order_id;
-- Combined per-order review avoids presenting allocated orders as awaiting standalone payout.
CREATE VIEW company_dana_combined_payout_review AS
 SELECT s.invoice_id AS order_id,'single' AS payout_mode,s.payout_ref AS payout_ref,s.disposition,s.fee_variance_idr,s.revised_stress_contribution_idr,0 AS bank_cash_verified,0 AS accounting_posted,0 AS commercial_entitlement FROM company_dana_payout_review s WHERE NOT EXISTS(SELECT 1 FROM company_dana_batch_allocation a WHERE a.order_id=s.invoice_id)
 UNION ALL SELECT order_id,'batch',batch_ref,disposition,fee_variance_idr,revised_stress_contribution_idr,0,0,0 FROM company_dana_batch_order_review;
