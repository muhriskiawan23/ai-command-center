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
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
import {openDanaRefundReportFixture,readDanaRefundReport} from '../src/company-dana-refund-report-offline.js';
const origin='https://finance.example.test';
function envFor(db){let reads=0;const adapter={prepare(q){const ex=a=>({first:async()=>{reads++;return db.prepare(q).get(...a)??null},all:async()=>{reads++;return {results:db.prepare(q).all(...a)}}});return {...ex([]),bind(...a){return ex(a)}}},async batch(stmts){db.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.all());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,CHAT_LIMITER:{limit:async()=>({success:true})},BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED:'true',BOR_COMPANY_REVERSAL_REPORT_ENABLED:'true',BOR_COMPANY_DANA_REFUND_REPORT_ENABLED:'true'};return {env,adapter,reads:()=>reads,call:(path,id='111111',patch={},headers={},method='GET')=>dispatchCompanyFinance(new Request(origin+path,{headers,method}),{...env,...patch},{getSession:async()=>id?{id}:null,clock:()=>at+10000})}}
function run(name,fn){test(name,async()=>{const db=fixture();try{await fn(db,envFor(db))}finally{db.close()}})}
run('active and pending refund account views agree, owner scoped',async(db,f)=>{const v=seed(db);post(db);let a=await f.call('/api/account/subscription');assert.equal(a.status,200);assert.equal((await a.json()).subscription.credits.available,500000);refund(db,v);a=await f.call('/api/account/subscription');assert.equal(a.status,200);const body=await a.json();assert.equal(body.subscription.credits.available,0);assert.equal(body.subscription.credits.frozen,500000);assert.equal(body.commercialEntitlement,false);const h=await f.call('/api/account/transactions');assert.equal((await h.json()).transactions[0].status,'refund_hold');assert.deepEqual((await (await f.call('/api/account/transactions','222222')).json()).transactions,[]);});
run('pending claim does not reverse revenue, proposal does, no actual cash',async(db,f)=>{const v=seed(db);post(db);refund(db,v);let p=await readDanaRefundReport(f.adapter,at+10000);assert.equal(p.pendingRefundHoldCount,1);assert.equal(p.reversedGrossMicroUsd,'0');assert.equal(p.grossReceiptsMicroUsd,'3990000');observe(db,v);retain(db);p=await readDanaRefundReport(f.adapter,at+10000);assert.equal(p.pendingRefundHoldCount,0);assert.equal(p.reversedGrossMicroUsd,'3990000');assert.equal(p.adjustedRevenueMicroUsd,'0');assert.equal(p.bankCashMovementVerified,false);assert.equal(p.cashFlowMicroUsd,null);assert.equal((await (await f.call('/api/account/transactions')).json()).transactions[0].status,'correction_proposal_retained');});
run('unposted refund counted but not recorded as revenue',async(db,f)=>{const v=seed(db,'one','111111','basic',0,false);refund(db,v);observe(db,v);const p=await readDanaRefundReport(f.adapter,at+10000);assert.equal(p.unpostedPaymentReviewCount,1);assert.equal(p.refundClaimAmountIdr,'73381');assert.equal(p.grossReceiptsMicroUsd,'0');assert.equal(p.reversedGrossMicroUsd,'0');});
run('admin HTML and CSV report no private ids; trial balance unavailable',async(db,f)=>{ready(db);retain(db);const h=await f.call('/admin/finance','999999');assert.equal(h.status,200);assert.match(await h.text(),/SIMULASI/);const csv=await f.call('/admin/finance/report.csv','999999');assert.equal(csv.status,200);assert.match(csv.headers.get('cache-control'),/no-store/);const body=await csv.text();assert.match(body,/synthetic_dana_refund_review_only,refundClaimAmountIdr,73381/);assert.match(body,/cashFlowMicroUsd,unavailable/);assert.doesNotMatch(body,/111111|dana-offline:one/);assert.equal((await f.call('/admin/finance/trial-balance.csv','999999')).status,503)});
run('auth and rate checks before DB read',async(db,f)=>{assert.equal((await f.call('/admin/finance','111111')).status,403);assert.equal((await f.call('/admin/finance',null)).status,401);assert.equal((await f.call('/api/account/subscription?owner=222222')).status,403);assert.equal((await f.call('/api/account/subscription','111111',{}, {Origin:'https://evil.test'})).status,403);assert.equal((await f.call('/api/account/subscription','111111',{CHAT_LIMITER:{limit:async()=>({success:false})}})).status,429);assert.equal(f.reads(),0)});
run('disabled or incomplete mode never falls back to old reports',async(db,f)=>{assert.equal((await f.call('/api/account/subscription','111111',{BOR_COMPANY_DANA_REFUND_REPORT_ENABLED:'false'})).status,503);assert.equal((await f.call('/admin/finance','999999',{BOR_COMPANY_REVERSAL_REPORT_ENABLED:'false'})).status,503);db.exec('DROP TRIGGER company_dana_refund_hold_fence');await assert.rejects(()=>openDanaRefundReportFixture(f.env),/incomplete/);assert.equal((await f.call('/api/account/subscription')).status,503)});
run('historical cutoff before claim fails closed rather than showing wrong report',async(db,f)=>{ready(db);retain(db);await assert.rejects(()=>readDanaRefundReport(f.adapter,at+6000));});
run('non-DANA synthetic records fail closed',async(db,f)=>{quote(db,'legacy');db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('legacy','111111','legacy-ref',73381,at+1000,'synthetic_merchant_fixture');await assert.rejects(()=>readDanaRefundReport(f.adapter,at+10000));assert.equal((await f.call('/api/account/subscription')).status,503)});
