-- Fresh isolated QA only. Apply after dana-unpaid-closure.sql.
-- All units are milli-credits: 1 unit = 1 micro-USD at the candidate tariff.
-- No live provider dispatch or production entitlement is authorized.
CREATE TABLE dana_review_meter_install_guard(ok INTEGER NOT NULL CHECK(ok=1)) STRICT;
INSERT INTO dana_review_meter_install_guard SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_usage) THEN 1 ELSE 0 END;
DROP TABLE dana_review_meter_install_guard;
CREATE TABLE dana_review_meter_hold (
 request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id) BETWEEN 1 AND 128),
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id),
 owner_id TEXT NOT NULL,
 provider TEXT NOT NULL, model TEXT NOT NULL, rate_version TEXT NOT NULL,
 modality TEXT NOT NULL CHECK(modality IN ('text','image','voice','embedding','tool','external')),
 quote_json TEXT NOT NULL CHECK(json_valid(quote_json)),
 max_units INTEGER NOT NULL CHECK(max_units BETWEEN 1 AND 2000000),
 held_ms INTEGER NOT NULL CHECK(held_ms>=0)
) STRICT;
CREATE INDEX dana_review_meter_hold_invoice ON dana_review_meter_hold(invoice_id);
CREATE TABLE dana_review_meter_outcome (
 request_id TEXT PRIMARY KEY NOT NULL REFERENCES dana_review_meter_hold(request_id),
 invoice_id TEXT NOT NULL REFERENCES dana_review_grant(invoice_id), owner_id TEXT NOT NULL,
 provider TEXT NOT NULL, receipt_id TEXT NOT NULL CHECK(length(receipt_id) BETWEEN 1 AND 128),
 kind TEXT NOT NULL CHECK(kind IN ('measured','verified_no_charge')),
 units INTEGER NOT NULL CHECK((kind='measured' AND units>0) OR (kind='verified_no_charge' AND units=0)),
 final_ms INTEGER NOT NULL CHECK(final_ms>=0),
 UNIQUE(provider,receipt_id)
) STRICT;
CREATE VIEW dana_review_meter_balance AS
 SELECT g.invoice_id,g.owner_id,g.starts_ms,g.ends_ms,g.grant_units,
 COALESCE((SELECT sum(u.units) FROM dana_review_usage u WHERE u.invoice_id=g.invoice_id),0) AS spent_units,
 COALESCE((SELECT sum(h.max_units) FROM dana_review_meter_hold h WHERE h.invoice_id=g.invoice_id AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)),0) AS held_units
 FROM dana_review_grant g;
CREATE TRIGGER dana_meter_hold_guard BEFORE INSERT ON dana_review_meter_hold BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=NEW.request_id)
 OR EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_balance b JOIN dana_ledger_receipt r ON r.invoice_id=b.invoice_id AND r.owner_id=b.owner_id WHERE b.invoice_id=NEW.invoice_id AND b.owner_id=NEW.owner_id AND NEW.held_ms>=b.starts_ms AND NEW.held_ms<b.ends_ms AND NEW.max_units<=b.grant_units-b.spent_units-b.held_units)
 OR EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=NEW.owner_id AND g.ends_ms>NEW.held_ms)
 OR EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM dana_review_meter_hold h LEFT JOIN dana_review_meter_outcome o ON o.request_id=h.request_id WHERE h.invoice_id=NEW.invoice_id AND (h.held_ms>NEW.held_ms OR o.final_ms>NEW.held_ms))
 THEN RAISE(ABORT,'meter hold not eligible') END;
 SELECT CASE WHEN json_extract(NEW.quote_json,'$.provider') IS NOT NEW.provider OR json_extract(NEW.quote_json,'$.model') IS NOT NEW.model OR json_extract(NEW.quote_json,'$.version') IS NOT NEW.rate_version OR json_extract(NEW.quote_json,'$.modality') IS NOT NEW.modality OR json_extract(NEW.quote_json,'$.maxUnitsCost') IS NOT NEW.max_units THEN RAISE(ABORT,'meter quote mismatch') END;
END;
CREATE TRIGGER dana_meter_outcome_guard BEFORE INSERT ON dana_review_meter_outcome BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_outcome WHERE request_id=NEW.request_id OR (provider=NEW.provider AND receipt_id=NEW.receipt_id))
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h WHERE h.request_id=NEW.request_id AND h.invoice_id=NEW.invoice_id AND h.owner_id=NEW.owner_id AND h.provider=NEW.provider AND NEW.units<=h.max_units AND NEW.final_ms>=h.held_ms)
 THEN RAISE(ABORT,'meter outcome not eligible') END;
END;
CREATE TRIGGER dana_meter_usage_fence BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o JOIN dana_review_meter_hold h ON h.request_id=o.request_id WHERE o.request_id=NEW.request_id AND o.kind='measured' AND o.invoice_id=NEW.invoice_id AND o.owner_id=NEW.owner_id AND o.units=NEW.units AND o.final_ms=NEW.used_ms AND h.max_units>=NEW.units) THEN RAISE(ABORT,'meter outcome required') END;
END;
CREATE TRIGGER dana_meter_outcome_apply AFTER INSERT ON dana_review_meter_outcome WHEN NEW.kind='measured' BEGIN
 INSERT INTO dana_review_usage(request_id,invoice_id,owner_id,units,used_ms) VALUES(NEW.request_id,NEW.invoice_id,NEW.owner_id,NEW.units,NEW.final_ms);
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id AND invoice_id=NEW.invoice_id AND owner_id=NEW.owner_id AND units=NEW.units AND used_ms=NEW.final_ms) THEN RAISE(ABORT,'meter debit missing') END;
END;
CREATE TRIGGER dana_meter_hold_no_update BEFORE UPDATE ON dana_review_meter_hold BEGIN SELECT RAISE(ABORT,'immutable meter hold'); END;
CREATE TRIGGER dana_meter_hold_no_delete BEFORE DELETE ON dana_review_meter_hold BEGIN SELECT RAISE(ABORT,'immutable meter hold'); END;
CREATE TRIGGER dana_meter_outcome_no_update BEFORE UPDATE ON dana_review_meter_outcome BEGIN SELECT RAISE(ABORT,'immutable meter outcome'); END;
CREATE TRIGGER dana_meter_outcome_no_delete BEFORE DELETE ON dana_review_meter_outcome BEGIN SELECT RAISE(ABORT,'immutable meter outcome'); END;
