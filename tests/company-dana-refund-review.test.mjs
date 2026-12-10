import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const root=new URL('../',import.meta.url);
const at=1796817257245;
const schema=(db,path)=>db.exec(readFileSync(new URL(path,root),'utf8'));
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF');
 for(const f of ['0001_order_journal','0002_notify_reconciliation','0003_paid_observation','0004_single_dispatched_attempt','0005_refund_claim','0006_refund_observation'])schema(db,'sandbox/dana/migrations/'+f+'.sql');
 for(const f of ['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline'])schema(db,'evaluation/'+f+'.sql');
 return db;
}
function quote(db,id='one',owner='111111',sku='basic',offset=0){
 const t=at+offset,amount=sku==='basic'?73381:183727,price=sku==='basic'?3990000:9990000,units=sku==='basic'?500000:2000000;
 db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',t,t+900000,amount,price,units);
 return [t,amount];
}
function seed(db,id='one',owner='111111',sku='basic',offset=0,settle=true){
 const [t,amount]=quote(db,id,owner,sku,offset),expires=t+900000,paid=t+1000,claim=t+2000,complete=t+3000,attempt='a-'+id,ref='r-'+id;
 db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run(id,owner,amount,expires,t);
 db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(attempt,id,'m','c','hosted','day','create-'+id,'95221','{}','{}','/sandbox',expires,t,t);
 db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched',updated_at=? WHERE id=?").run(t+1,attempt);
 db.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=?,updated_at=? WHERE id=?").run(ref,t+2,attempt);
 db.prepare('INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(attempt,'m','c','day','query-'+id,'00',ref,amount,claim);
 db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=? WHERE attempt_id=?").run(complete,paid,attempt);
 if(settle)db.prepare('INSERT INTO dana_offline_settlement_candidate VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',attempt,'m','c',ref,amount,t,expires,paid,complete,t+3100);
 return {id,owner,attempt,ref,amount,t};
}
const post=(db,id='one',t=at+4000,mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_offline_posting VALUES(?,?)').run(id,t).changes;
const row=db=>db.prepare('SELECT * FROM company_dana_offline_posting_status').get();
const counts=db=>['company_dana_offline_posting','company_official_settlement_fixture','company_credit_terms','company_subscription_receipt_fixture'].map(t=>db.prepare('SELECT count(*) n FROM '+t).get().n);
const refund=(db,v)=>db.prepare('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)').run(v.id,v.attempt,'m','c',v.ref,'refund-'+v.id,v.amount,v.t+5000);
function check(name,fn){test(name,()=>{const db=fixture();try{fn(db)}finally{db.close()}})}
const observe=(db,v,state='refund_response_candidate',observed=v.t+7000)=>db.prepare('INSERT INTO dana_sandbox_refund_observations VALUES(?,?,?,?,?,?,?)').run(v.id,'m','refund-'+v.id,state,state==='refund_response_candidate'?'provider-'+v.id:null,state==='refund_response_candidate'?v.t+6000:null,observed);
const retain=(db,id='one',now=at+8000,mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_refund_review_request VALUES(?,?)').run(id,now).changes;
const reviewCounts=db=>['company_dana_refund_review_request','company_official_reversal_fixture','company_reversal_correction_register'].map(t=>db.prepare('SELECT count(*) n FROM '+t).get().n);
const status=db=>db.prepare('SELECT * FROM company_dana_refund_review_status').get();
function ready(db,sku='basic',offset=0){const v=seed(db,'one','111111',sku,offset);post(db,v.id,v.t+4000);refund(db,v);observe(db,v);return v;}
check('claim only never creates correction',db=>{const v=seed(db);post(db);refund(db,v);assert.throws(()=>retain(db));assert.deepEqual(reviewCounts(db),[0,0,0]);assert.equal(status(db).disposition,'refund_hold');assert.equal(status(db).bank_cash_verified,0)});
for(const state of ['pending_review','review_required'])check(state+' is not a refund response candidate',db=>{const v=seed(db);post(db);refund(db,v);observe(db,v,state);assert.throws(()=>retain(db));assert.deepEqual(reviewCounts(db),[0,0,0])});
check('unposted payment stays review only',db=>{const v=seed(db);refund(db,v);observe(db,v);assert.throws(()=>retain(db));assert.equal(status(db).disposition,'unposted_payment_review');assert.deepEqual(reviewCounts(db),[0,0,0])});
check('matched Basic refund makes balanced proposal once',db=>{ready(db);assert.equal(retain(db),1);assert.equal(retain(db,'one',at+9000,'OR REPLACE'),0);assert.deepEqual(reviewCounts(db),[1,1,1]);const j=db.prepare('SELECT sum(debit_micro_usd) d,sum(credit_micro_usd) c FROM company_reversal_proposed_journal').get();assert.deepEqual({...j},{d:3990000,c:3990000});assert.equal(status(db).accounting_posted,0);assert.equal(status(db).bank_cash_verified,0);assert.equal(row(db).simulated_available_units,0);assert.deepEqual(counts(db),[1,1,1,1]);assert.equal(db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n,0)});
check('Pro correction earned and deferred sum to price',db=>{ready(db,'pro');retain(db);const c=db.prepare('SELECT * FROM company_reversal_correction_register').get();assert.equal(c.gross_micro_usd,9990000);assert.equal(c.earned_micro_usd,Math.floor(9990000*6000/2592000000));assert.equal(c.earned_micro_usd+c.deferred_micro_usd,9990000)});
check('future evidence not retained early',db=>{ready(db);assert.throws(()=>retain(db,'one',at+6999));assert.deepEqual(reviewCounts(db),[0,0,0])});
check('direct reversal bypass blocked',db=>{ready(db);assert.throws(()=>db.prepare('INSERT INTO company_official_reversal_fixture VALUES(?,?,?,?,?,?,?,?)').run('one','111111','dana-offline:one','fake','chargeback',73381,at+7000,'synthetic_reversal_fixture'));assert.deepEqual(reviewCounts(db),[0,0,0])});
check('suppressed register causes complete rollback',db=>{ready(db);db.exec('CREATE TRIGGER suppress_correction BEFORE INSERT ON company_reversal_correction_register BEGIN SELECT RAISE(IGNORE); END');assert.throws(()=>retain(db,'one',at+8000,'OR IGNORE'));assert.deepEqual(reviewCounts(db),[0,0,0]);assert.deepEqual(counts(db),[1,1,1,1])});
check('transaction rollback and retry',db=>{ready(db);db.exec('BEGIN');retain(db);db.exec('ROLLBACK');assert.deepEqual(reviewCounts(db),[0,0,0]);assert.equal(retain(db),1)});
check('immutable review and backdated replay rejected',db=>{ready(db);retain(db);assert.throws(()=>db.exec('UPDATE company_dana_refund_review_request SET retained_ms=1'));assert.throws(()=>db.exec('DELETE FROM company_dana_refund_review_request'));assert.throws(()=>retain(db,'one',at+7999,'OR REPLACE'));assert.deepEqual(reviewCounts(db),[1,1,1])});
check('refund reference namespace cannot be used for unrelated subscription',db=>{quote(db,'legacy');assert.throws(()=>db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('legacy','111111','dana-refund:one',73381,at+1000,'synthetic_merchant_fixture'));assert.deepEqual(counts(db),[0,0,0,0])});
check('existing held provider cost preserved after proposal',db=>{const v=seed(db);post(db);db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run('job','official:one','111111',at+4500,1000,'p','r');refund(db,v);observe(db,v);retain(db);db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('p','expense','job','basic','r',at+9000,800,800);assert.equal(db.prepare('SELECT sum(cost_micro_usd) n FROM company_expense_receipts').get().n,800);assert.equal(row(db).simulated_available_units,0);assert.throws(()=>db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run('new','official:one','111111',at+9000,1000,'p','r'))});
check('refund before candidate creation remains visible without a correction',db=>{const v=seed(db,'one','111111','basic',0,false);refund(db,v);observe(db,v);assert.throws(()=>retain(db));assert.equal(status(db).disposition,'unposted_payment_review');assert.deepEqual(reviewCounts(db),[0,0,0])});
