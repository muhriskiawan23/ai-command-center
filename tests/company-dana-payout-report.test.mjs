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
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
import {readDanaRefundReport} from '../src/company-dana-refund-report-offline.js';
const origin='https://finance.example.test';
function envFor(db){let reads=0;const adapter={prepare(q){const ex=a=>({first:async()=>{reads++;return db.prepare(q).get(...a)??null},all:async()=>{reads++;return {results:db.prepare(q).all(...a)}}});return {...ex([]),bind(...a){return ex(a)}}},async batch(stmts){db.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.all());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,CHAT_LIMITER:{limit:async()=>({success:true})},BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED:'true',BOR_COMPANY_REVERSAL_REPORT_ENABLED:'true',BOR_COMPANY_DANA_REFUND_REPORT_ENABLED:'true',BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED:'true'};return {env,adapter,reads:()=>reads,call:(path,id='111111',patch={},headers={},method='GET')=>dispatchCompanyFinance(new Request(origin+path,{headers,method}),{...env,...patch},{getSession:async()=>id?{id}:null,clock:()=>at+10000})}}
function run(name,fn){test(name,async()=>{const db=fixture();try{await fn(db,envFor(db))}finally{db.close()}})}
const report=(f,now=at+10000)=>readDanaRefundReport(f.adapter,now,{payout:true});
run('batch counted once alongside single payout and unassigned invoice',async(db,f)=>{complete(db);batchBank(db);const v=ready(db,'three','333333');gateway(db,v);bank(db,v);ready(db,'four','444444');const p=await report(f);assert.equal(p.payoutBatchCount,1);assert.equal(p.payoutSingleCount,1);assert.equal(p.payoutMatchedCount,2);assert.equal(p.payoutUnassignedOrderCount,1);assert.equal(p.payoutReportedGrossIdr,'220143');assert.equal(p.payoutObservedBankIdr,'217833');assert.equal(p.payoutMatchedNetIdr,'217833');assert.equal(p.bankCashMovementVerified,false);assert.equal(p.cashFlowMicroUsd,null)});
run('pending and mismatched batch not matched, refund precedence',async(db,f)=>{const [a,b]=pair(db);header(db);alloc(db,a);let p=await report(f);assert.equal(p.payoutAllocationPendingCount,1);assert.equal(p.payoutUnassignedOrderCount,1);alloc(db,b);seal(db);p=await report(f);assert.equal(p.payoutAwaitingBankCount,1);batchBank(db,{net_idr:145221});p=await report(f);assert.equal(p.payoutMismatchCount,1);assert.equal(p.payoutMatchedNetIdr,'0');refund(db,a);p=await report(f);assert.equal(p.payoutRefundReviewCount,1);assert.equal(p.payoutMismatchCount,0);assert.equal(p.payoutObservedBankIdr,'145221')});
run('HTML and CSV aggregate only, trial balance blocked',async(db,f)=>{complete(db);batchBank(db);const h=await f.call('/admin/finance','999999');assert.equal(h.status,200);assert.match(await h.text(),/Transfer batch dihitung satu kali/);const csv=await f.call('/admin/finance/report.csv','999999');assert.equal(csv.status,200);const body=await csv.text();assert.match(body,/payoutObservedBankIdr,145222/);assert.match(body,/payoutMatchedCount,1/);assert.doesNotMatch(body,/111111|batch-one|batch-line/);assert.match(csv.headers.get('cache-control'),/no-store/);assert.equal((await f.call('/admin/finance/trial-balance.csv','999999')).status,503)});
run('authorization precedes all payout DB reads',async(db,f)=>{assert.equal((await f.call('/admin/finance','111111')).status,403);assert.equal((await f.call('/admin/finance',null)).status,401);assert.equal((await f.call('/admin/finance','999999',{CHAT_LIMITER:{limit:async()=>({success:false})}})).status,429);assert.equal(f.reads(),0)});
run('flag off preserves refund only and incomplete flag fails closed',async(db,f)=>{complete(db);batchBank(db);const r=await f.call('/admin/finance/report.csv','999999',{BOR_COMPANY_DANA_PAYOUT_REPORT_ENABLED:'false'});assert.equal(r.status,200);assert.doesNotMatch(await r.text(),/payoutObservedBankIdr/);assert.equal((await f.call('/admin/finance','999999',{BOR_COMPANY_DANA_REFUND_REPORT_ENABLED:'false'})).status,503)});
run('schema missing payout fence unavailable; no fallback',async(db,f)=>{db.exec('DROP TRIGGER company_dana_single_bank_batch_fence');assert.equal((await f.call('/admin/finance','999999')).status,503)});
run('historical cutoff before bank evidence rejected',async(db,f)=>{complete(db);batchBank(db);await assert.rejects(()=>report(f,at+9999),/payout evidence mismatch/)});
run('customer report contains no bank or payout reference',async(db,f)=>{complete(db);batchBank(db);const r=await f.call('/api/account/transactions');assert.equal(r.status,200);const body=await r.text();assert.doesNotMatch(body,/batch-one|batch-line|payoutObservedBankIdr/);assert.equal(JSON.parse(body).commercialEntitlement,false)});
run('missing order coverage fails closed',async(db,f)=>{complete(db);db.exec('DROP VIEW company_dana_combined_payout_review; CREATE VIEW company_dana_combined_payout_review AS SELECT order_id,\'batch\' AS payout_mode,batch_ref AS payout_ref,\'allocation_pending\' AS disposition,0 AS bank_cash_verified,0 AS accounting_posted,0 AS commercial_entitlement FROM company_dana_batch_allocation WHERE 0');await assert.rejects(()=>report(f),/incomplete payout coverage/)});
