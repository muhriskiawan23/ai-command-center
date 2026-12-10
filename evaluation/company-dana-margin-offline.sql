-- Evaluation only. Load after DANA posting schema in a fresh isolated fixture.
-- Planning inputs, NOT actual provider fees or bank settlement evidence.
CREATE TABLE company_dana_margin_install_guard(ok INTEGER NOT NULL CHECK(ok=1)) STRICT;
INSERT INTO company_dana_margin_install_guard SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_sandbox_invoices) THEN 1 ELSE 0 END;
DROP TABLE company_dana_margin_install_guard;
CREATE TABLE company_dana_margin_fixture (
 order_id TEXT PRIMARY KEY NOT NULL REFERENCES company_official_invoice_fixture(order_id),
 cost_fx_idr INTEGER NOT NULL CHECK(cost_fx_idr BETWEEN 1 AND 100000),
 fee_idr INTEGER NOT NULL CHECK(fee_idr BETWEEN 0 AND 1000000000),
 fee_tax_idr INTEGER NOT NULL CHECK(fee_tax_idr BETWEEN 0 AND 1000000000),
 fx_reserve_idr INTEGER NOT NULL CHECK(fx_reserve_idr BETWEEN 0 AND 1000000000),
 refund_reserve_idr INTEGER NOT NULL CHECK(refund_reserve_idr BETWEEN 0 AND 1000000000),
 other_cost_idr INTEGER NOT NULL CHECK(other_cost_idr BETWEEN 0 AND 1000000000),
 min_margin_bps INTEGER NOT NULL CHECK(min_margin_bps BETWEEN 0 AND 10000),
 fee_basis TEXT NOT NULL CHECK(length(trim(fee_basis)) BETWEEN 1 AND 128),
 fx_basis TEXT NOT NULL CHECK(length(trim(fx_basis)) BETWEEN 1 AND 128),
 recorded_ms INTEGER NOT NULL,
 source TEXT NOT NULL CHECK(source='synthetic_assumption')
) STRICT;
CREATE TRIGGER company_dana_margin_guard BEFORE INSERT ON company_dana_margin_fixture
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM company_dana_margin_fixture WHERE order_id=NEW.order_id) THEN RAISE(ABORT,'immutable margin snapshot conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=NEW.order_id) OR NOT EXISTS(
 SELECT 1 FROM company_official_invoice_fixture q WHERE q.order_id=NEW.order_id AND NEW.recorded_ms=q.issued_ms
 AND q.amount_idr-NEW.fee_idr-NEW.fee_tax_idr-NEW.fx_reserve_idr-NEW.refund_reserve_idr-NEW.other_cost_idr-NEW.cost_fx_idr*CASE q.sku WHEN 'basic' THEN 1 ELSE 4 END >= (q.amount_idr*NEW.min_margin_bps+9999)/10000
 ) THEN RAISE(ABORT,'margin missing, late or below threshold') END;
END;
CREATE TRIGGER company_dana_margin_no_update BEFORE UPDATE ON company_dana_margin_fixture BEGIN SELECT RAISE(ABORT,'immutable margin snapshot'); END;
CREATE TRIGGER company_dana_margin_no_delete BEFORE DELETE ON company_dana_margin_fixture BEGIN SELECT RAISE(ABORT,'retained margin snapshot'); END;
CREATE TRIGGER company_dana_order_margin_fence BEFORE INSERT ON dana_sandbox_invoices
WHEN NOT EXISTS(SELECT 1 FROM company_dana_margin_fixture WHERE order_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'margin snapshot required'); END;
CREATE VIEW company_dana_margin_projection AS
 SELECT m.*,q.sku,q.amount_idr AS gross_idr,q.price_micro_usd,
 m.cost_fx_idr*CASE q.sku WHEN 'basic' THEN 1 ELSE 4 END AS stress_provider_cost_idr,
 q.amount_idr-m.fee_idr-m.fee_tax_idr-m.fx_reserve_idr-m.refund_reserve_idr-m.other_cost_idr-m.cost_fx_idr*CASE q.sku WHEN 'basic' THEN 1 ELSE 4 END AS planned_contribution_idr,
 (q.amount_idr*m.min_margin_bps+9999)/10000 AS required_contribution_idr,
 0 AS actual_fee_verified,0 AS commercial_entitlement
 FROM company_dana_margin_fixture m JOIN company_official_invoice_fixture q ON q.order_id=m.order_id;
