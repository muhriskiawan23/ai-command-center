// Focused in-memory SQLite rehearsal. Not the complete commercial migration or Workerd.
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import {commercialHoldInsertSql} from '../../evaluation/core-agent-commercial-lot-selection.mjs';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE dana_review_grant(invoice_id TEXT PRIMARY KEY,owner_id TEXT,starts_ms INTEGER,ends_ms INTEGER,grant_units INTEGER);
 CREATE TABLE replacements(prior_invoice TEXT PRIMARY KEY,replaced_ms INTEGER);
 CREATE TABLE receipts(invoice_id TEXT PRIMARY KEY,owner_id TEXT);
 CREATE TABLE upgrade_pending(invoice_id TEXT PRIMARY KEY);
 CREATE TABLE reversals(owner_id TEXT PRIMARY KEY);
 CREATE TABLE dana_review_usage(request_id TEXT PRIMARY KEY,invoice_id TEXT,owner_id TEXT,units INTEGER,used_ms INTEGER);
 CREATE TABLE dana_review_meter_hold(request_id TEXT PRIMARY KEY,invoice_id TEXT,owner_id TEXT,provider TEXT,model TEXT,rate_version TEXT,modality TEXT,quote_json TEXT,max_units INTEGER,held_ms INTEGER);
 CREATE TABLE dana_review_meter_outcome(request_id TEXT PRIMARY KEY,invoice_id TEXT,owner_id TEXT,provider TEXT,receipt_id TEXT,kind TEXT CHECK(kind IN ('measured','verified_no_charge')),units INTEGER CHECK((kind='measured' AND units>0) OR (kind='verified_no_charge' AND units=0)),final_ms INTEGER,UNIQUE(provider,receipt_id));
 CREATE VIEW dana_review_meter_balance AS SELECT g.*,COALESCE((SELECT sum(u.units) FROM dana_review_usage u WHERE u.invoice_id=g.invoice_id),0) AS spent_units,COALESCE((SELECT sum(h.max_units) FROM dana_review_meter_hold h WHERE h.invoice_id=g.invoice_id AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)),0) AS held_units FROM dana_review_grant g;
 CREATE VIEW bor_commercial_credit_lots AS SELECT g.invoice_id AS order_id,g.owner_id AS user_id,g.starts_ms,min(g.ends_ms,COALESCE(x.replaced_ms,g.ends_ms)) AS ends_ms FROM dana_review_grant g JOIN receipts r ON r.invoice_id=g.invoice_id AND r.owner_id=g.owner_id LEFT JOIN replacements x ON x.prior_invoice=g.invoice_id;
 CREATE TRIGGER hold_guard BEFORE INSERT ON dana_review_meter_hold BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=NEW.request_id) OR EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_balance b JOIN receipts r ON r.invoice_id=b.invoice_id AND r.owner_id=b.owner_id WHERE b.invoice_id=NEW.invoice_id AND b.owner_id=NEW.owner_id AND NEW.held_ms>=b.starts_ms AND NEW.held_ms<b.ends_ms AND NEW.max_units<=b.grant_units-b.spent_units-b.held_units)
 OR EXISTS(SELECT 1 FROM replacements WHERE prior_invoice=NEW.invoice_id) OR EXISTS(SELECT 1 FROM upgrade_pending WHERE invoice_id=NEW.invoice_id) OR EXISTS(SELECT 1 FROM reversals WHERE owner_id=NEW.owner_id)
 THEN RAISE(ABORT,'meter hold not eligible') END; END;
 CREATE TRIGGER dana_meter_outcome_guard BEFORE INSERT ON dana_review_meter_outcome BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dana_review_meter_outcome WHERE request_id=NEW.request_id OR (provider=NEW.provider AND receipt_id=NEW.receipt_id))
 OR NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h WHERE h.request_id=NEW.request_id AND h.invoice_id=NEW.invoice_id AND h.owner_id=NEW.owner_id AND h.provider=NEW.provider AND NEW.units<=h.max_units AND NEW.final_ms>=h.held_ms)
 THEN RAISE(ABORT,'meter outcome not eligible') END;
 END;
 -- Reduced usage fences matching the conservative expiry/reversal policy.
 CREATE TRIGGER synthetic_usage_eligibility BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=NEW.invoice_id AND g.owner_id=NEW.owner_id AND NEW.used_ms>=g.starts_ms AND NEW.used_ms<g.ends_ms) THEN RAISE(ABORT,'usage not eligible') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM reversals WHERE owner_id=NEW.owner_id) THEN RAISE(ABORT,'owner reversal review') END;
 END;
 CREATE TRIGGER dana_meter_usage_fence BEFORE INSERT ON dana_review_usage BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o JOIN dana_review_meter_hold h ON h.request_id=o.request_id WHERE o.request_id=NEW.request_id AND o.kind='measured' AND o.invoice_id=NEW.invoice_id AND o.owner_id=NEW.owner_id AND o.units=NEW.units AND o.final_ms=NEW.used_ms AND h.max_units>=NEW.units) THEN RAISE(ABORT,'meter outcome required') END;
 END;
 CREATE TRIGGER dana_meter_outcome_apply AFTER INSERT ON dana_review_meter_outcome WHEN NEW.kind='measured' BEGIN
 INSERT INTO dana_review_usage(request_id,invoice_id,owner_id,units,used_ms) VALUES(NEW.request_id,NEW.invoice_id,NEW.owner_id,NEW.units,NEW.final_ms);
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dana_review_usage WHERE request_id=NEW.request_id AND invoice_id=NEW.invoice_id AND owner_id=NEW.owner_id AND units=NEW.units AND used_ms=NEW.final_ms) THEN RAISE(ABORT,'meter debit missing') END;
 END;`);
 db.exec("INSERT INTO dana_review_grant VALUES('basic','100001',0,1000,100); INSERT INTO receipts VALUES('basic','100001');");
 const hold=(request='r',units=10,at=200)=>db.prepare(commercialHoldInsertSql('commercial-v1')).run(request,'model','v1','{}',units,at,'100001',at,at,units);
 const outcome=({request='r',invoice='basic',owner='100001',receipt='receipt',kind='measured',units=3,at=201}={})=>db.prepare('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)').run(request,invoice,owner,'openai-responses',receipt,kind,units,at);
 const balance=(invoice='basic')=>{const r=db.prepare('SELECT spent_units,held_units FROM dana_review_meter_balance WHERE invoice_id=?').get(invoice);return [r.spent_units,r.held_units];};
 return {db,hold,outcome,balance};
}
test('pending upgrade denies new hold, then exact replacement selects Pro',t=>{const f=fixture(t);f.db.exec("INSERT INTO upgrade_pending VALUES('basic')");assert.throws(()=>f.hold(),/meter hold not eligible/);assert.deepEqual(f.balance(),[0,0]);f.db.exec("INSERT INTO replacements VALUES('basic',200); INSERT INTO dana_review_grant VALUES('pro','100001',200,1200,200); INSERT INTO receipts VALUES('pro','100001');");f.hold();assert.deepEqual(f.balance(),[0,0]);assert.deepEqual(f.balance('pro'),[0,10]);});
test('duplicate reservation does not double-hold',t=>{const f=fixture(t);f.hold();assert.throws(()=>f.hold(),/meter hold not eligible/);assert.deepEqual(f.balance(),[0,10]);});
test('measured outcome converts hold into exact debit and denies replay',t=>{const f=fixture(t);f.hold();f.outcome();assert.deepEqual(f.balance(),[3,0]);assert.throws(()=>f.outcome(),/meter outcome not eligible/);assert.deepEqual(f.balance(),[3,0]);});
test('verified no charge releases hold without debit; replay denied',t=>{const f=fixture(t);f.hold();f.outcome({kind:'verified_no_charge',units:0});assert.deepEqual(f.balance(),[0,0]);assert.throws(()=>f.outcome({kind:'verified_no_charge',units:0}),/meter outcome not eligible/);assert.throws(()=>f.outcome(),/meter outcome not eligible/);});
test('wrong owner, excessive usage and pre-hold final time denied',t=>{const f=fixture(t);f.hold();for(const q of [{owner:'100002'},{units:11},{at:199}])assert.throws(()=>f.outcome(q),/meter outcome not eligible/);assert.deepEqual(f.balance(),[0,10]);});
test('debit fault rolls back outcome and retry charges once',t=>{const f=fixture(t);f.hold();f.db.exec("CREATE TRIGGER fault BEFORE INSERT ON dana_review_usage BEGIN SELECT RAISE(ABORT,'injected debit fault'); END;");assert.throws(()=>f.outcome(),/injected debit fault/);assert.deepEqual(f.balance(),[0,10]);assert.equal(f.db.prepare('SELECT count(*) AS n FROM dana_review_meter_outcome').get().n,0);f.db.exec('DROP TRIGGER fault');f.outcome();assert.deepEqual(f.balance(),[3,0]);});
test('same provider receipt cannot settle a second request',t=>{const f=fixture(t);f.hold();f.hold('s');f.outcome();assert.throws(()=>f.outcome({request:'s'}),/meter outcome not eligible/);assert.deepEqual(f.balance(),[3,10]);});
test('owner reversal blocks new hold; prior unresolved hold retained',t=>{const f=fixture(t);f.hold();f.db.exec("INSERT INTO reversals VALUES('100001')");assert.throws(()=>f.hold('s'),/meter hold not eligible/);assert.deepEqual(f.balance(),[0,10]);});
test('exact expiry blocks new hold and late measured outcome; prior hold retained',t=>{const f=fixture(t);f.hold('r',10,999);assert.equal(f.hold('s',10,1000).changes,0);for(const at of [1000,1001])assert.throws(()=>f.outcome({at}),/usage not eligible/);assert.deepEqual(f.balance(),[0,10]);assert.equal(f.db.prepare('SELECT count(*) AS n FROM dana_review_meter_outcome').get().n,0);});
test('measured outcome before expiry settles once',t=>{const f=fixture(t);f.hold('r',10,998);f.outcome({at:999});assert.deepEqual(f.balance(),[3,0]);});
test('reversal blocks pending measured outcome and retains hold',t=>{const f=fixture(t);f.hold();f.db.exec("INSERT INTO reversals VALUES('100001')");assert.throws(()=>f.outcome(),/owner reversal review/);assert.deepEqual(f.balance(),[0,10]);assert.equal(f.db.prepare('SELECT count(*) AS n FROM dana_review_meter_outcome').get().n,0);});
test('direct debit without measured outcome blocked',t=>{const f=fixture(t);f.hold();assert.throws(()=>f.db.exec("INSERT INTO dana_review_usage VALUES('r','basic','100001',3,201)"),/meter outcome required/);assert.deepEqual(f.balance(),[0,10]);});
