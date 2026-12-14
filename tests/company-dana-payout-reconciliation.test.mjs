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
 for(const f of ['dana-offline-atomic-settlement','company-expense-ledger-offline','company-official-invoice-offline','company-dana-offline-posting','company-official-reversal-offline','company-reversal-register-offline','company-dana-refund-review-offline','company-dana-margin-offline','company-dana-payout-reconciliation-offline'])schema(db,'evaluation/'+f+'.sql');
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
check('awaiting gateway and bank then exact synthetic match, no cash or ledger posting',db=>{const v=ready(db);assert.equal(view(db).disposition,'awaiting_gateway');assert.equal(gateway(db,v),1);assert.equal(view(db).disposition,'awaiting_bank');assert.equal(bank(db,v),1);const r=view(db);assert.equal(r.disposition,'synthetic_match');assert.equal(r.gateway_net_idr,72611);assert.equal(r.bank_variance_idr,0);assert.equal(r.fee_variance_idr,220);assert.equal(r.revised_stress_contribution_idr,49611);for(const k of ['bank_cash_verified','actual_fee_verified','accounting_posted','commercial_entitlement'])assert.equal(r[k],0);assert.deepEqual(counts(db),[1,1,1,1]);assert.equal(db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n,0)});
check('amount mismatch retained for review, not overwritten',db=>{const v=ready(db);gateway(db,v);bank(db,v,{net_idr:72610});assert.equal(view(db).disposition,'amount_mismatch');assert.equal(view(db).bank_variance_idr,-1);assert.throws(()=>bank(db,v,{},'OR REPLACE'));assert.equal(view(db).bank_net_idr,72610)});
check('wrong merchant, reference, gross and arithmetic rejected',db=>{const v=ready(db);for(const patch of [{merchant_id:'wrong'},{client_id:'wrong'},{provider_ref:'wrong'},{gross_idr:1,net_idr:1},{net_idr:1},{source:'actual'}])assert.throws(()=>gateway(db,v,patch));assert.equal(view(db).disposition,'awaiting_gateway')});
check('payout must have posted order and valid timestamps',db=>{const v=seed(db);assert.throws(()=>gateway(db,v));post(db);assert.throws(()=>gateway(db,v,{settled_ms:at+3999}));assert.throws(()=>gateway(db,v,{observed_ms:at+5999}));assert.equal(gateway(db,v),1)});
check('bank requires gateway payout, matching reference and timestamps',db=>{const v=ready(db);assert.throws(()=>bank(db,v));gateway(db,v);for(const patch of [{payout_ref:'wrong'},{booked_ms:at+5999},{observed_ms:at+6999},{source:'actual'}])assert.throws(()=>bank(db,v,patch));assert.equal(bank(db,v),1)});
check('exact replays harmless and conflicting replacements rejected',db=>{const v=ready(db);gateway(db,v);bank(db,v);assert.equal(gateway(db,v,{},'OR REPLACE'),0);assert.equal(bank(db,v,{},'OR REPLACE'),0);assert.throws(()=>gateway(db,v,{fee_idr:701,net_idr:v.amount-771},'OR IGNORE'));assert.throws(()=>bank(db,v,{line_ref:'changed'},'OR REPLACE'));assert.equal(view(db).disposition,'synthetic_match')});
check('payout and bank line cannot be reused across orders',db=>{const a=ready(db),b=ready(db,'two','222222');gateway(db,a);bank(db,a);assert.throws(()=>gateway(db,b,{payout_ref:'payout-one'},'OR REPLACE'));gateway(db,b);assert.throws(()=>bank(db,b,{line_ref:'line-one'},'OR REPLACE'));assert.equal(view(db,'two').disposition,'awaiting_bank')});
check('refund supersedes matched disposition without deleting history',db=>{const v=ready(db);gateway(db,v);bank(db,v);refund(db,v);assert.equal(view(db).disposition,'refund_review');assert.equal(view(db).bank_net_idr,72611);assert.equal(row(db).simulated_available_units,0)});
check('immutable evidence and atomic rollback',db=>{const v=ready(db);db.exec('BEGIN');gateway(db,v);bank(db,v);db.exec('ROLLBACK');assert.equal(view(db).disposition,'awaiting_gateway');gateway(db,v);bank(db,v);for(const q of ['UPDATE company_dana_payout_fixture SET fee_idr=0','DELETE FROM company_dana_payout_fixture','UPDATE company_dana_bank_line_fixture SET net_idr=1','DELETE FROM company_dana_bank_line_fixture'])assert.throws(()=>db.exec(q));assert.equal(view(db).disposition,'synthetic_match')});
