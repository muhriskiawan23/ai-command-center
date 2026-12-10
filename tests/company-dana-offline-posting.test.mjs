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
 for(const f of ['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting'])schema(db,'evaluation/'+f+'.sql');
 return db;
}
function quote(db,id='one',owner='111111',sku='basic',offset=0){
 const t=at+offset,amount=sku==='basic'?73381:183727,price=sku==='basic'?3990000:9990000,units=sku==='basic'?500000:2000000;
 db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',t,t+900000,amount,price,units);
 return [t,amount];
}
function seed(db,id='one',owner='111111',sku='basic',offset=0){
 const [t,amount]=quote(db,id,owner,sku,offset),expires=t+900000,paid=t+1000,claim=t+2000,complete=t+3000,attempt='a-'+id,ref='r-'+id;
 db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run(id,owner,amount,expires,t);
 db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(attempt,id,'m','c','hosted','day','create-'+id,'95221','{}','{}','/sandbox',expires,t,t);
 db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched',updated_at=? WHERE id=?").run(t+1,attempt);
 db.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=?,updated_at=? WHERE id=?").run(ref,t+2,attempt);
 db.prepare('INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(attempt,'m','c','day','query-'+id,'00',ref,amount,claim);
 db.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=? WHERE attempt_id=?").run(complete,paid,attempt);
 db.prepare('INSERT INTO dana_offline_settlement_candidate VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',attempt,'m','c',ref,amount,t,expires,paid,complete,t+3100);
 return {id,owner,attempt,ref,amount,t};
}
const post=(db,id='one',t=at+4000,mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_offline_posting VALUES(?,?)').run(id,t).changes;
const row=db=>db.prepare('SELECT * FROM company_dana_offline_posting_status').get();
const counts=db=>['company_dana_offline_posting','company_official_settlement_fixture','company_credit_terms','company_subscription_receipt_fixture'].map(t=>db.prepare('SELECT count(*) n FROM '+t).get().n);
const refund=(db,v)=>db.prepare('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)').run(v.id,v.attempt,'m','c',v.ref,'refund-'+v.id,v.amount,v.t+5000);
function check(name,fn){test(name,()=>{const db=fixture();try{fn(db)}finally{db.close()}})}
check('Basic atomic posting and replay',db=>{seed(db);assert.equal(post(db),1);assert.equal(post(db,'one',at+5000,'OR REPLACE'),0);assert.deepEqual(counts(db),[1,1,1,1]);assert.equal(row(db).simulated_available_units,500000);assert.equal(row(db).commercial_entitlement,0);assert.equal(row(db).posted_ms,at+4000);const r=db.prepare('SELECT record_json FROM company_subscription_receipt_fixture').get();assert.equal(JSON.parse(r.record_json).payment.source,'synthetic_merchant_fixture');});
check('Pro atomic posting',db=>{seed(db,'one','111111','pro');post(db);assert.equal(row(db).simulated_available_units,2000000);assert.equal(row(db).commercial_entitlement,0)});
check('quote required before DANA invoice',db=>{assert.throws(()=>db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run('one','111111',73381,at+900000,at))});
check('mismatched quote owner',db=>{quote(db);assert.throws(()=>db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run('one','222222',73381,at+900000,at))});
check('missing paid candidate',db=>{quote(db);assert.throws(()=>post(db));assert.deepEqual(counts(db),[0,0,0,0])});
check('legacy synthetic settlement bypass blocked',db=>{seed(db);assert.throws(()=>db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('one','111111','legacy',73381,at+1000,'synthetic_merchant_fixture'));assert.deepEqual(counts(db),[0,0,0,0])});
check('direct term bypass blocked',db=>{seed(db);assert.throws(()=>db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('official:one','one','111111','basic',at+1000,at+1000+2592000000,500000))});
check('direct receipt bypass blocked',db=>{seed(db);assert.throws(()=>db.prepare('INSERT INTO company_subscription_receipt_fixture VALUES(?,?,?,?,?)').run('one','111111','dana-offline:one',at+1000,'{}'))});
check('posting before evidence committed',db=>{seed(db);assert.throws(()=>post(db,'one',at+3000));assert.deepEqual(counts(db),[0,0,0,0])});
check('refund before posting fails closed',db=>{const v=seed(db);refund(db,v);assert.throws(()=>post(db));assert.deepEqual(counts(db),[0,0,0,0])});
check('refund after posting freezes new holds/topups and retains receipt',db=>{const v=seed(db);post(db);refund(db,v);assert.throws(()=>post(db,'one',at+6000));assert.throws(()=>db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run('job','official:one','111111',at+6000,1000,'p','r'));assert.throws(()=>db.prepare('INSERT INTO company_topup_grant_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('top','ref','official:one','111111',at+6000,1000,5000,100,'v'));assert.equal(row(db).disposition,'refund_hold');assert.equal(row(db).simulated_available_units,0);assert.deepEqual(counts(db),[1,1,1,1]);});
check('overlap with existing legacy term rolls back all writes even OR IGNORE',db=>{seed(db);db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('legacy','legacy','111111','basic',at,at+2592000000,500000);assert.throws(()=>post(db,'one',at+4000,'OR IGNORE'));assert.deepEqual(counts(db),[0,0,1,0])});
check('transaction rollback removes posting, term, and finance receipt',db=>{seed(db);db.exec('BEGIN');post(db);db.exec('ROLLBACK');assert.deepEqual(counts(db),[0,0,0,0]);assert.equal(post(db),1)});
check('suppressed receipt triggers atomic rollback',db=>{seed(db);db.exec('CREATE TRIGGER suppress_receipt BEFORE INSERT ON company_subscription_receipt_fixture BEGIN SELECT RAISE(IGNORE); END');assert.throws(()=>post(db));assert.deepEqual(counts(db),[0,0,0,0])});
check('reserved reference cannot be used by unrelated synthetic settlement',db=>{quote(db);assert.throws(()=>db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('one','111111','dana-offline:one',73381,at+1000,'synthetic_merchant_fixture'))});
check('posting immutable and conflicting retry fails',db=>{seed(db);post(db);assert.throws(()=>db.exec('UPDATE company_dana_offline_posting SET posted_ms=0'));assert.throws(()=>db.exec('DELETE FROM company_dana_offline_posting'));assert.throws(()=>post(db,'one',at+3999,'OR REPLACE'));assert.deepEqual(counts(db),[1,1,1,1])});
