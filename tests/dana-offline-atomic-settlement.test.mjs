import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const root=new URL('../',import.meta.url);
const start=1796817257245;
const files=['0001_order_journal','0002_notify_reconciliation','0003_paid_observation','0004_single_dispatched_attempt','0005_refund_claim','0006_refund_observation'];
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const f of files)db.exec(readFileSync(new URL('sandbox/dana/migrations/'+f+'.sql',root),'utf8'));
 db.exec(readFileSync(new URL('evaluation/dana-offline-atomic-settlement.sql',root),'utf8'));
 return db;
}
function seed(db,id='one',owner='owner',sku='basic',offset=0,status='00'){
 const issued=start+offset,expires=issued+900000,paid=issued+1000,claim=issued+2000,complete=issued+3000;
 const amount=sku==='basic'?73381:183727,attempt='a-'+id,reference='r-'+id;
 db.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run(id,owner,amount,expires,issued);
 db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(attempt,id,'m','c','hosted','day','create-'+id,'95221','{}','{}','/sandbox',expires,issued,issued);
 db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched',updated_at=? WHERE id=?").run(issued+1,attempt);
 db.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=?,updated_at=? WHERE id=?").run(reference,issued+2,attempt);
 db.prepare('INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(attempt,'m','c','day','query-'+id,status,reference,amount,claim);
 db.prepare('UPDATE dana_sandbox_notify_queries SET state=?,completed_at=?,paid_at_ms=? WHERE attempt_id=?').run(status==='00'?'matched_paid_candidate':'matched_cancelled',complete,status==='00'?paid:null,attempt);
 return [id,owner,sku,'official-20261209-v1',attempt,'m','c',reference,amount,issued,expires,paid,complete,complete+100];
}
const insert=(db,values,mode='')=>db.prepare('INSERT '+mode+' INTO dana_offline_settlement_candidate VALUES('+values.map(()=>'?').join(',')+')').run(...values);
const read=(db,id='one')=>db.prepare('SELECT * FROM dana_offline_settlement_projection WHERE invoice_id=?').get(id);
function refund(db,v){db.prepare('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)').run(v[0],v[4],v[5],v[6],v[7],'refund-'+v[0],v[8],v[13]+1);}
function change(v,i,x){return v.map((old,j)=>j===i?x:old)}
test('Basic projection: one row, 500 credits simulated, no commercial entitlement',()=>{const db=fixture();try{const v=seed(db);assert.equal(insert(db,v).changes,1);const r=read(db);assert.equal(r.simulated_grant_units,500000);assert.equal(r.list_price_micro_usd,3990000);assert.equal(r.simulated_end_ms-r.simulated_start_ms,2592000000);assert.equal(r.commercial_entitlement,0);assert.equal(r.disposition,'review_required');}finally{db.close()}});
test('Pro projection and replay preserve original timestamp',()=>{const db=fixture();try{const v=seed(db,'one','owner','pro');insert(db,v);assert.equal(insert(db,change(v,13,v[13]+1)).changes,0);assert.equal(read(db).simulated_grant_units,2000000);assert.equal(read(db).list_price_micro_usd,9990000);assert.equal(read(db).committed_ms,v[13]);}finally{db.close()}});
for(const [label,i,value] of [['wrong owner',1,'other'],['wrong catalog',3,'other'],['wrong attempt',4,'bad'],['wrong merchant',5,'bad'],['wrong client',6,'bad'],['wrong provider reference',7,'bad'],['wrong amount',8,73382],['wrong issue time',9,start+1],['wrong expiry',10,start+899999],['wrong paid time',11,start+999],['wrong completion time',12,start+3001],['commit before completion',13,start+2999]]){
 test(label+' rejected without partial projection',()=>{const db=fixture();try{const v=seed(db);assert.throws(()=>insert(db,change(v,i,value)));assert.equal(read(db),undefined)}finally{db.close()}});
}
test('cancelled observation cannot settle',()=>{const db=fixture();try{const v=seed(db,'one','owner','basic',0,'05');assert.throws(()=>insert(db,v));assert.equal(read(db),undefined)}finally{db.close()}});
test('refund claim wins before settlement',()=>{const db=fixture();try{const v=seed(db);refund(db,v);assert.throws(()=>insert(db,v));assert.equal(read(db),undefined)}finally{db.close()}});
test('later refund claim holds retained projection and replay fails closed',()=>{const db=fixture();try{const v=seed(db);insert(db,v);refund(db,v);assert.equal(read(db).disposition,'refund_hold');assert.equal(read(db).commercial_entitlement,0);assert.throws(()=>insert(db,change(v,13,v[13]+10)));assert.equal(read(db).committed_ms,v[13])}finally{db.close()}});
test('same owner overlapping second invoice blocked; different owner allowed',()=>{const db=fixture();try{insert(db,seed(db));const b=seed(db,'two','owner','pro',100);assert.throws(()=>insert(db,b));assert.equal(read(db,'two'),undefined);insert(db,seed(db,'three','other','basic',100));assert.equal(read(db,'three').commercial_entitlement,0)}finally{db.close()}});
test('nonoverlapping term boundary allowed',()=>{const db=fixture();try{insert(db,seed(db));insert(db,seed(db,'two','owner','pro',2592000000));assert.equal(read(db,'two').sku,'pro')}finally{db.close()}});
test('update delete and replacement cannot alter committed evidence',()=>{const db=fixture();try{const v=seed(db);insert(db,v);assert.throws(()=>db.exec("UPDATE dana_offline_settlement_candidate SET owner_id='other'"));assert.throws(()=>db.exec('DELETE FROM dana_offline_settlement_candidate'));assert.throws(()=>insert(db,change(v,13,v[13]-1),'OR REPLACE'));assert.equal(insert(db,change(v,13,v[13]+1),'OR REPLACE').changes,0);assert.equal(read(db).committed_ms,v[13]);}finally{db.close()}});
test('transaction rollback leaves neither receipt nor simulated term',()=>{const db=fixture();try{const v=seed(db);db.exec('BEGIN');insert(db,v);db.exec('ROLLBACK');assert.equal(read(db),undefined);assert.equal(insert(db,v).changes,1)}finally{db.close()}});
