import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const schema=name=>readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8');
const DAY=86400000,TERM=30*DAY;
function fixture(t,cap=null){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(schema('company-expense-ledger-offline.sql'));
 db.exec(schema('company-funding-envelope-offline.sql'));
 const seed=n=>db.prepare('INSERT INTO company_funding_envelope_fixture VALUES(1,?)').run(n);
 if(cap!==null)seed(cap);
 const term=(id,sku='basic',start=0)=>db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run(id,'order-'+id,'user-'+id,sku,start,start+TERM,sku==='basic'?500000:2000000);
 const hold=(id,termId,time,units)=>db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run(id,termId,'user-'+termId,time,units,'p','v');
 const receipt=(id,time,cost,debit,bucket='basic')=>db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('p','receipt-'+id,id,bucket,'v',time,cost,debit);
 const topup=(id,time,units)=>db.prepare('INSERT INTO company_topup_grant_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('topup-'+id,'topup-ref-'+id,'a','user-a',time,units,units*3,1000,'v');
 const view=()=>db.prepare('SELECT * FROM company_funding_grant_capacity_fixture').get();
 return {db,seed,term,hold,receipt,topup,view};
}
test('explicit immutable envelope is required before any paid grant or reservation',t=>{
 const f=fixture(t);assert.equal(f.view(),undefined);assert.throws(()=>f.term('a'),/funding unavailable/);
 f.seed(1000000);assert.throws(()=>f.seed(2000000),/fresh synthetic/);
 assert.throws(()=>f.db.exec('INSERT OR REPLACE INTO company_funding_envelope_fixture VALUES(1,2000000)'),/fresh synthetic/);
 assert.throws(()=>f.db.exec('UPDATE company_funding_envelope_fixture SET cap_micro_usd=2000000'),/immutable/);
 assert.throws(()=>f.db.exec('DELETE FROM company_funding_envelope_fixture'),/immutable/);
 f.term('a');assert.equal(f.view().headroom_micro_usd,500000);
});
test('global grants and topups share one ceiling across owners; no capacity promise',t=>{
 const f=fixture(t,3100000);f.term('a');f.term('b','pro');
 assert.equal(f.view().basic_grants_only,1);assert.equal(f.view().pro_grants_only,0);
 f.topup('a',1,100000);f.term('c');assert.equal(f.view().headroom_micro_usd,0);
 assert.throws(()=>f.term('d'),/funding unavailable/);assert.throws(()=>f.topup('b',2,1000),/funding unavailable/);
 assert.throws(()=>f.hold('blocked','a',2,1),/funding unavailable/);
 assert.equal(f.view().committed_micro_usd,3100000);
});
test('pending risk covers zero-debit settlement without losing promised credits',t=>{
 const f=fixture(t,900000);f.term('a');f.hold('job','a',1,400000);
 assert.equal(f.view().headroom_micro_usd,0);assert.equal(f.view().pending_exposure,400000);
 assert.throws(()=>f.hold('another','a',2,1),/funding unavailable/);
 f.receipt('job',3,300000,0);assert.equal(f.view().recorded_cost,300000);assert.equal(f.view().credit_liability,500000);assert.equal(f.view().pending_exposure,0);assert.equal(f.view().headroom_micro_usd,100000);
 f.hold('next','a',4,100000);f.receipt('next',5,80000,80000);f.receipt('next',5,80000,80000);
 assert.equal(f.view().recorded_cost,380000);assert.equal(f.view().credit_liability,420000);assert.equal(f.view().headroom_micro_usd,100000);
});
test('unknown holds and expired unused grants remain committed, actual free overruns remain visible',t=>{
 const f=fixture(t,1000000);f.term('a');f.hold('unknown','a',1,200000);
 f.receipt('free',TERM+1,400000,0,'free');assert.equal(f.view().committed_micro_usd,1100000);assert.equal(f.view().overrun_micro_usd,100000);
 assert.equal(f.view().pending_exposure,200000);assert.equal(f.view().credit_liability,500000);assert.equal(f.view().headroom_micro_usd,0);
 assert.throws(()=>f.term('new','basic',TERM+1),/funding unavailable/);
 f.receipt('unknown',TERM+2,200000,0);assert.equal(f.view().committed_micro_usd,1100000);assert.equal(f.view().pending_exposure,0);
});
test('cannot retrofit an envelope after source data already exists',t=>{
 const f=fixture(t);f.receipt('free',0,1,0,'free');assert.throws(()=>f.seed(1000000),/fresh synthetic/);assert.equal(f.view(),undefined);
});
