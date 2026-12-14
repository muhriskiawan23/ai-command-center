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
 for(const f of ['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline','company-dana-margin-offline','company-dana-payout-reconciliation-offline','company-dana-batch-payout-offline'])schema(db,'evaluation/'+f+'.sql');
 return db;
}
function quote(db,id='one',owner='111111',sku='basic',offset=0){
 const t=at+offset,amount=sku==='basic'?73381:183727,price=sku==='basic'?3990000:9990000,units=sku==='basic'?500000:2000000;
 db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,sku,'official-20261209-v1',t,t+900000,amount,price,units);
 return [t,amount];
}
function seed(db,id='one',owner='111111',sku='basic',offset=0,settle=true){
 const [t,amount]=quote(db,id,owner,sku,offset),expires=t+900000,paid=t+1000,claim=t+2000,complete=t+3000,attempt='a-'+id,ref='r-'+id;
 db.prepare('INSERT INTO company_dana_margin_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,20000,500,50,1000,1000,1000,1000,'fee assumption','FX assumption',t,'synthetic_assumption');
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
const gateway=(db,v,patch={},mode='')=>{const x={order_id:v.id,merchant_id:'m',client_id:'c',provider_ref:v.ref,payout_ref:'payout-'+v.id,gross_idr:v.amount,fee_idr:700,tax_idr:70,net_idr:v.amount-770,settled_ms:v.t+6000,observed_ms:v.t+7000,source:'synthetic_gateway_statement',...patch};return db.prepare('INSERT '+mode+' INTO company_dana_payout_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(x)).changes};
const bank=(db,v,patch={},mode='')=>{const x={payout_ref:'payout-'+v.id,bank_alias:'bank-qa',line_ref:'line-'+v.id,net_idr:v.amount-770,booked_ms:v.t+8000,observed_ms:v.t+9000,source:'synthetic_bank_statement',...patch};return db.prepare('INSERT '+mode+' INTO company_dana_bank_line_fixture VALUES(?,?,?,?,?,?,?)').run(...Object.values(x)).changes};
const view=(db,id='one')=>db.prepare('SELECT * FROM company_dana_payout_review WHERE invoice_id=?').get(id);
function ready(db,id='one',owner='111111'){const v=seed(db,id,owner);post(db,id);return v}
const header=(db,patch={},mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_batch_fixture VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values({batch_ref:'batch-one',merchant_id:'m',client_id:'c',expected_count:2,gross_idr:146762,fee_idr:1400,tax_idr:140,net_idr:145222,settled_ms:at+6000,observed_ms:at+7000,source:'synthetic_gateway_batch',...patch})).changes;
const alloc=(db,v,patch={},mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_batch_allocation VALUES(?,?,?,?,?,?,?)').run(...Object.values({order_id:v.id,batch_ref:'batch-one',provider_ref:v.ref,gross_idr:v.amount,fee_idr:700,tax_idr:70,net_idr:v.amount-770,...patch})).changes;
const seal=(db,ref='batch-one',now=at+8000,mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_batch_seal VALUES(?,?)').run(ref,now).changes;
const batchBank=(db,patch={},mode='')=>db.prepare('INSERT '+mode+' INTO company_dana_batch_bank_fixture VALUES(?,?,?,?,?,?,?)').run(...Object.values({batch_ref:'batch-one',bank_alias:'bank-qa',line_ref:'batch-line',net_idr:145222,booked_ms:at+9000,observed_ms:at+10000,source:'synthetic_bank_statement',...patch})).changes;
const batchView=db=>db.prepare("SELECT * FROM company_dana_batch_review WHERE batch_ref='batch-one'").get();
const pair=db=>[ready(db),ready(db,'two','222222')];
function complete(db){const [a,b]=pair(db);header(db);alloc(db,a);alloc(db,b);seal(db);return [a,b]}
check('two orders share one transfer and combined review is unique',db=>{const [a,b]=pair(db);header(db);assert.equal(batchView(db).disposition,'allocation_pending');alloc(db,a);alloc(db,b);seal(db);assert.equal(batchView(db).disposition,'awaiting_bank');batchBank(db);const r=batchView(db);assert.equal(r.disposition,'synthetic_match');assert.equal(r.bank_variance_idr,0);assert.equal(r.allocated_count,2);for(const k of ['bank_cash_verified','actual_fee_verified','accounting_posted','commercial_entitlement'])assert.equal(r[k],0);assert.deepEqual(db.prepare('SELECT order_id,payout_mode,disposition FROM company_dana_combined_payout_review ORDER BY order_id').all().map(x=>({...x})),[{order_id:'one',payout_mode:'batch',disposition:'synthetic_match'},{order_id:'two',payout_mode:'batch',disposition:'synthetic_match'}]);assert.equal(db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n,0)});
check('incomplete allocations cannot seal or accept bank line',db=>{const [a,b]=pair(db);header(db);alloc(db,a);assert.throws(()=>seal(db));assert.throws(()=>batchBank(db));assert.equal(batchView(db).allocated_count,1);alloc(db,b);seal(db)});
check('incorrect totals, scope and allocation overage rejected',db=>{const [a,b]=pair(db);header(db);for(const patch of [{provider_ref:'wrong'},{gross_idr:1,net_idr:1},{fee_idr:1401,net_idr:a.amount-1471},{batch_ref:'wrong'}])assert.throws(()=>alloc(db,a,patch));alloc(db,a);assert.throws(()=>alloc(db,b,{fee_idr:699,net_idr:b.amount-769,tax_idr:70}));alloc(db,b);seal(db)});
check('equal totals required for all components, not just net',db=>{const [a,b]=pair(db);header(db,{gross_idr:146763,fee_idr:1401});alloc(db,a);alloc(db,b);assert.throws(()=>seal(db));assert.equal(batchView(db).disposition,'allocation_pending')});
check('single and batch payouts mutually exclusive in both directions',db=>{const [a,b]=pair(db);gateway(db,a);header(db);assert.throws(()=>alloc(db,a));alloc(db,b);assert.throws(()=>gateway(db,b));assert.throws(()=>header(db,{batch_ref:'payout-one'},'OR REPLACE'));assert.throws(()=>gateway(db,b,{payout_ref:'batch-one'}))});
check('allocation cannot be reused or replaced across batches',db=>{const [a,b]=pair(db);header(db);header(db,{batch_ref:'batch-two'});alloc(db,a);assert.throws(()=>alloc(db,a,{batch_ref:'batch-two'},'OR REPLACE'));assert.throws(()=>alloc(db,a,{},'OR IGNORE'));alloc(db,b);seal(db);assert.throws(()=>alloc(db,b,{},'OR REPLACE'))});
check('bank line cannot be used by standalone or another batch in either direction',db=>{const [a,b]=complete(db);const c=ready(db,'three','333333');gateway(db,c);bank(db,c,{line_ref:'standalone-line'});assert.throws(()=>batchBank(db,{line_ref:'standalone-line'}));batchBank(db);const d=ready(db,'four','444444');gateway(db,d);assert.throws(()=>bank(db,d,{line_ref:'batch-line'}));header(db,{batch_ref:'batch-two'});assert.throws(()=>batchBank(db,{batch_ref:'batch-two'}));});
check('mismatch retained and exact bank and seal retries harmless',db=>{complete(db);assert.equal(seal(db,'batch-one',at+8000,'OR REPLACE'),0);assert.throws(()=>seal(db,'batch-one',at+8001,'OR REPLACE'));batchBank(db,{net_idr:145221});assert.equal(batchView(db).disposition,'amount_mismatch');assert.equal(batchView(db).bank_variance_idr,-1);assert.equal(batchBank(db,{net_idr:145221},'OR REPLACE'),0);assert.throws(()=>batchBank(db,{},'OR REPLACE'))});
check('refund freezes batch disposition without losing bank evidence',db=>{const [a,b]=complete(db);batchBank(db);refund(db,a);assert.equal(batchView(db).disposition,'refund_review');assert.equal(batchView(db).bank_net_idr,145222);assert.equal(db.prepare("SELECT count(*) n FROM company_dana_combined_payout_review WHERE disposition='refund_review'").get().n,2)});
check('all evidence immutable; transaction rollback releases allocations',db=>{const [a,b]=pair(db);db.exec('BEGIN');header(db);alloc(db,a);alloc(db,b);seal(db);batchBank(db);db.exec('ROLLBACK');assert.equal(batchView(db),undefined);header(db);alloc(db,a);alloc(db,b);seal(db);batchBank(db);for(const table of ['company_dana_batch_fixture','company_dana_batch_allocation','company_dana_batch_seal','company_dana_batch_bank_fixture']){assert.throws(()=>db.exec('DELETE FROM '+table));const col=table==='company_dana_batch_allocation'?'order_id':'batch_ref';assert.throws(()=>db.exec('UPDATE '+table+' SET '+col+'='+col))}});
check('two sealed batches cannot share bank line',db=>{complete(db);batchBank(db);const c=ready(db,'three','333333'),d=ready(db,'four','444444');header(db,{batch_ref:'batch-two'});alloc(db,c,{batch_ref:'batch-two'});alloc(db,d,{batch_ref:'batch-two'});seal(db,'batch-two');assert.throws(()=>batchBank(db,{batch_ref:'batch-two'},'OR REPLACE'));assert.equal(batchBank(db,{batch_ref:'batch-two',line_ref:'batch-line-two'}),1)});
check('batch merchant scope prevents allocation across merchant identities',db=>{const [a,b]=pair(db);header(db,{merchant_id:'wrong'});assert.throws(()=>alloc(db,a));assert.throws(()=>alloc(db,b));assert.equal(batchView(db).allocated_count,0)});
