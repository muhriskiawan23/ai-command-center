import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createDanaCommercialLedgerCandidate} from '../src/dana-commercial-ledger-candidate.js';
const now=1796875200000,period=2592000000;
function setup(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');for(const name of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence'])db.exec(readFileSync(new URL('../evaluation/'+name+'.sql',import.meta.url),'utf8'));return db;}
function prepare(db,id,patch={}){db.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,'owner','basic','a-'+id,'merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',now,now+900000,null);db.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('r-'+id,id);db.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run('merchant','a-'+id,'r-'+id,id,73381);db.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,'merchant','a-'+id,'r-'+id,JSON.stringify({invoiceId:id,ownerId:'owner',merchantId:'merchant',clientId:'client',attemptId:'a-'+id,providerReference:'r-'+id,sku:'basic',mode:'hosted',catalogVersion:'official-20261209-v1',amountIdr:73381,issuedMs:now,expiresMs:now+900000,paidAtMs:now,commercialEntitlement:false,authorization:'not_granted',...patch}));}
function settle(db,id,start=now,at=now){db.exec('BEGIN');try{db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,'merchant','r-'+id,'owner','basic');db.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,'owner',500000,start,start+period,at);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
const use=(db,r,id,units,at=now,owner='owner')=>db.prepare('INSERT INTO dana_review_usage VALUES(?,?,?,?,?)').run(r,id,owner,units,at);
const balance=(db,id)=>db.prepare('SELECT COALESCE(sum(delta_units),0) AS n FROM dana_review_credit_ledger WHERE invoice_id=?').get(id).n;
test('atomic settlement creates one ledger grant, duplicate cannot add credits',t=>{const db=setup(t);prepare(db,'one');settle(db,'one');assert.throws(()=>settle(db,'one'));assert.equal(balance(db,'one'),500000);});
test('invoice evidence mismatch prevents settlement and grant',t=>{const db=setup(t);prepare(db,'one',{clientId:'wrong'});assert.throws(()=>settle(db,'one'),/invoice evidence mismatch/);assert.equal(balance(db,'one'),0);});
test('payment after settlement clock rolls back',t=>{const db=setup(t);prepare(db,'one',{paidAtMs:now+1});assert.throws(()=>settle(db,'one'),/settlement before payment/);assert.equal(db.prepare('SELECT count(*) AS n FROM dana_review_settlement').get().n,0);});
test('debit is bounded, duplicate and replace rejected',t=>{const db=setup(t);prepare(db,'one');settle(db,'one');use(db,'req','one',499999);assert.throws(()=>use(db,'req','one',1),/duplicate usage/);assert.throws(()=>db.prepare('INSERT OR REPLACE INTO dana_review_usage VALUES(?,?,?,?,?)').run('req','one','owner',1,now),/duplicate usage/);assert.throws(()=>use(db,'next','one',2),/usage not eligible/);use(db,'last','one',1);assert.equal(balance(db,'one'),0);});
test('wrong account cannot spend',t=>{const db=setup(t);prepare(db,'one');settle(db,'one');assert.throws(()=>use(db,'req','one',1,now,'other'),/usage not eligible/);});
test('future renewal cannot spend before its start and expired credit cannot be used',t=>{const db=setup(t);prepare(db,'one');settle(db,'one');prepare(db,'two');settle(db,'two',now+period);assert.throws(()=>use(db,'early','two',1,now+period-1),/usage not eligible/);assert.throws(()=>use(db,'late','one',1,now+period),/usage not eligible/);use(db,'ok','two',1,now+period);assert.equal(balance(db,'two'),499999);});
test('refund hold freezes active usage and ledger history is immutable',t=>{const db=setup(t);prepare(db,'one');settle(db,'one');use(db,'req','one',1);db.prepare('INSERT INTO dana_review_hold VALUES(?,?)').run('one','refund');assert.throws(()=>use(db,'next','one',1),/usage not eligible/);assert.throws(()=>db.exec('DELETE FROM dana_review_usage'),/immutable usage/);assert.throws(()=>db.exec('UPDATE dana_review_usage SET units=2'),/immutable usage/);assert.equal(balance(db,'one'),499999);});

test('receipt is generated in the same transaction and is immutable',t=>{
 const db=setup(t);prepare(db,'one');settle(db,'one');
 const r=db.prepare('SELECT * FROM dana_ledger_receipt').get();
 assert.equal(r.owner_id,'owner');assert.equal(r.amount_idr,73381);assert.equal(r.grant_units,500000);
 assert.throws(()=>db.exec('UPDATE dana_ledger_receipt SET amount_idr=1'),/immutable receipt/);
 assert.throws(()=>db.exec('INSERT OR REPLACE INTO dana_ledger_receipt SELECT * FROM dana_ledger_receipt'),/receipt mismatch/);
});
test('receipt failure rolls back settlement and credit grant',t=>{
 const db=setup(t);prepare(db,'one');
 db.exec("CREATE TRIGGER qa_fail_receipt BEFORE INSERT ON dana_ledger_receipt BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
 assert.throws(()=>settle(db,'one'),/injected failure/);
 for(const table of ['dana_ledger_receipt','dana_review_grant','dana_review_settlement'])assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
});
function adapter(db,verifyReversal){
 const binding={prepare(sql){return {bind(...args){const params=/\?\d+/.test(sql)?[Object.fromEntries(args.map((v,i)=>['?'+(i+1),v]))]:args;return {first:()=>db.prepare(sql).get(...params),run:()=>{const before=db.prepare('SELECT total_changes() AS n').get().n;db.prepare(sql).run(...params);return {success:true,meta:{changes:db.prepare('SELECT total_changes() AS n').get().n-before}}}}}}},async batch(statements){db.exec('BEGIN');try{const r=statements.map(s=>s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 return createDanaCommercialLedgerCandidate({db:binding,mode:'isolated-review',merchantId:'merchant',verifyReversal,clock:()=>now+10});
}
const reversal={authenticated:true,authoritative:true,invoiceId:'one',merchantId:'merchant',providerReference:'r-one',amountIdr:73381,eventId:'refund-one',kind:'refund',reversedMs:now+1};
test('refund is atomic, idempotent and freezes queued terms even after expiry',async t=>{
 const db=setup(t);prepare(db,'one');settle(db,'one');use(db,'used','one',50);
 prepare(db,'two');settle(db,'two',now+period);
 const a=adapter(db,async()=>reversal);
 const rs=await Promise.all(Array.from({length:4},()=>a.recordReversal('one')));
 assert.equal(rs.filter(r=>r.result==='reversal_recorded').length,1);
 assert.equal(rs.filter(r=>r.result==='already_recorded').length,3);
 assert.equal(db.prepare('SELECT debt_units FROM dana_ledger_review_debt').get().debt_units,50);
 assert.equal(db.prepare('SELECT reason FROM dana_review_hold').get().reason,'refund');
 assert.throws(()=>use(db,'future','two',1,now+period),/owner reversal review/);
 assert.throws(()=>prepare(db,'three'),/owner reversal review/);
 assert.throws(()=>db.exec('DELETE FROM dana_ledger_reversal'),/immutable reversal/);
 assert.throws(()=>db.exec('INSERT OR REPLACE INTO dana_ledger_reversal SELECT * FROM dana_ledger_reversal'),/reversal mismatch/);
});
test('chargeback rejects mismatched or unverified evidence and records exact amount only',async t=>{
 const db=setup(t);prepare(db,'one');settle(db,'one');
 for(const change of [{amountIdr:1},{merchantId:'other'},{authenticated:false},{authoritative:false},{providerReference:'wrong'},{invoiceId:'other'}]){
  assert.equal((await adapter(db,async()=>({...reversal,...change})).recordReversal('one')).result,'review_required');
 }
 assert.equal(db.prepare('SELECT count(*) AS n FROM dana_ledger_reversal').get().n,0);
 assert.equal((await adapter(db,async()=>({...reversal,kind:'chargeback'})).recordReversal('one')).result,'reversal_recorded');
 assert.equal(db.prepare('SELECT reason FROM dana_review_hold').get().reason,'dispute');
 assert.equal((await adapter(db,async()=>reversal).recordReversal('one')).result,'review_required');
});
