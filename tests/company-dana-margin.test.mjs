import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const root=new URL('../',import.meta.url);
const at=1796817257245;
const schema=(db,path)=>db.exec(readFileSync(new URL(path,root),'utf8'));
function fixture(withMargin=true){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF');
 for(const f of ['0001_order_journal','0002_notify_reconciliation','0003_paid_observation','0004_single_dispatched_attempt','0005_refund_claim','0006_refund_observation'])schema(db,'sandbox/dana/migrations/'+f+'.sql');
 for(const f of ['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline'])schema(db,'evaluation/'+f+'.sql');
 if(withMargin)schema(db,'evaluation/company-dana-margin-offline.sql');
 return db;
}
function quote(db,id='one',owner='111111',sku='basic',offset=0){
 const t=at+offset,amount=sku==='basic'?73381:183727,price=sku==='basic'?3990000:9990000,units=sku==='basic'?500000:2000000;
 db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',t,t+900000,amount,price,units);
 return [t,amount];
}
const margin=(db,id='one',fx=20000,fee=500,tax=50,fxReserve=1000,refundReserve=1000,other=1000,bps=1000,time=at,source='synthetic_assumption',mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_margin_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,fx,fee,tax,fxReserve,refundReserve,other,bps,'test fee assumption','test FX assumption',time,source);
const order=(db,id='one',owner='111111',amount=73381)=>db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run(id,owner,amount,at+900000,at);
const view=db=>db.prepare('SELECT * FROM company_dana_margin_projection').get();
function check(name,fn){test(name,()=>{const db=fixture();try{fn(db)}finally{db.close()}})}
check('Basic stress margin uses fixed list IDR, separates fee and tax',db=>{quote(db);margin(db);order(db);const r=view(db);assert.equal(r.gross_idr,73381);assert.equal(r.stress_provider_cost_idr,20000);assert.equal(r.planned_contribution_idr,49831);assert.equal(r.required_contribution_idr,7339);assert.equal(r.actual_fee_verified,0);assert.equal(r.commercial_entitlement,0)});
check('Pro stress margin uses four USD provider budget',db=>{quote(db,'one','111111','pro');margin(db);order(db,'one','111111',183727);assert.equal(view(db).stress_provider_cost_idr,80000);assert.equal(view(db).planned_contribution_idr,100177)});
check('missing snapshot blocks order',db=>{quote(db);assert.throws(()=>order(db),/margin snapshot required/)});
check('excessive fee and strict minimum reject quote snapshot',db=>{quote(db);assert.throws(()=>margin(db,'one',20000,70000));assert.throws(()=>margin(db,'one',20000,500,50,1000,1000,1000,10000));assert.equal(view(db),undefined)});
check('snapshot requires matching quote issue time and synthetic source',db=>{quote(db);assert.throws(()=>margin(db,'one',20000,500,50,1000,1000,1000,1000,at+1));assert.throws(()=>margin(db,'one',20000,500,50,1000,1000,1000,1000,at,'actual'))});
check('snapshot cannot be replaced, updated or deleted',db=>{quote(db);margin(db);order(db);assert.throws(()=>margin(db,'one',20000,1,0,0,0,0,0,at,'synthetic_assumption','OR REPLACE'));assert.throws(()=>db.exec('UPDATE company_dana_margin_fixture SET fee_idr=0'));assert.throws(()=>db.exec('DELETE FROM company_dana_margin_fixture'));assert.equal(view(db).fee_idr,500)});
check('rounding exact threshold allows equality, rejects one rupiah below',db=>{quote(db);assert.throws(()=>margin(db,'one',20000,46043,0,0,0,0,1000));margin(db,'one',20000,46042,0,0,0,0,1000);assert.equal(view(db).planned_contribution_idr,7339);order(db)});
check('rollback preserves no partial snapshot or order',db=>{quote(db);db.exec('BEGIN');margin(db);order(db);db.exec('ROLLBACK');assert.equal(view(db),undefined);assert.equal(db.prepare('SELECT count(*) n FROM dana_sandbox_invoices').get().n,0);margin(db);order(db)});
test('installation after existing DANA orders aborts in transaction',()=>{const db=fixture(false);try{quote(db);order(db);db.exec('BEGIN');assert.throws(()=>schema(db,'evaluation/company-dana-margin-offline.sql'));db.exec('ROLLBACK');assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'company_dana_margin_%'").get().n,0)}finally{db.close()}});
