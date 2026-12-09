import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {captureOfficialDanaObservation,registerOfficialDanaInvoice} from '../src/company-dana-observation-inbox.js';
import {createOfficialInvoiceFixture} from '../src/company-official-invoice-fixture.js';
import {BOR_OFFICIAL_EFFECTIVE_AT_MS as at,officialPlan} from '../src/official-plan-catalog.js';
const sql=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
function adapter(db){return {prepare(q){const ex=a=>({first:async()=>db.prepare(q).get(...a)??null,all:async()=>({results:db.prepare(q).all(...a)}),run:async()=>({meta:{changes:Number(db.prepare(q).run(...a).changes)}})});return {...ex([]),bind(...a){return ex(a)}}},batch:async()=>{throw Error('unused')}}}
function setup(t){
 const finance=new DatabaseSync(':memory:'),dana=new DatabaseSync(':memory:');t.after(()=>{finance.close();dana.close()});
 for(const db of [finance,dana])db.exec('PRAGMA foreign_keys=ON');
 for(const p of ['company-expense-ledger-offline.sql','company-official-invoice-offline.sql','company-dana-observation-inbox-offline.sql'])finance.exec(sql('evaluation/'+p));
 // Deliberately omit 0004 to reproduce historical competing attempts; integrated suite covers full migrations.
 for(const p of ['0001_order_journal.sql','0002_notify_reconciliation.sql','0003_paid_observation.sql','0005_refund_claim.sql','0006_refund_observation.sql'])dana.exec(sql('sandbox/dana/migrations/'+p));
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED:'true',BOR_COMPANY_DANA_INBOX_ENABLED:'true',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter(finance),DANA_SANDBOX_DB:adapter(dana),DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_MERCHANT_ID:'merchant',DANA_SANDBOX_CLIENT_ID:'client'};
 return {finance,dana,env};
}
const marginInputs={fxIdrPerUsd:'20000',fxSource:'fixture',gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000};
async function seed(f,{sku,owner,orderId,mode,ref,attempt,paid=at+1000,expiry=at+900000}){
 const price=Number(officialPlan(sku).priceIdr);
 await createOfficialInvoiceFixture(f.env,{owner,orderId,sku,now:at,expiresAtMs:at+900000,marginInputs});
 const d=f.dana;
 d.prepare('INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?)').run(orderId,owner,price,expiry,at);
 d.prepare('INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(attempt,orderId,'merchant','client',mode,'2026-12-09','CREATE-'+attempt,'12345','{}','{}','/fixture',expiry,at,at);
 d.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id=?").run(attempt);
 d.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=? WHERE id=?").run(ref,attempt);
 d.prepare("INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,'00',?,?,?)").run(attempt,'merchant','client','2026-12-09','QUERY-'+attempt,ref,price,at+2000);
 d.prepare("UPDATE dana_sandbox_notify_queries SET state='matched_paid_candidate',completed_at=?,paid_at_ms=? WHERE attempt_id=?").run(at+3000,paid,attempt);
}
test('two actual SQLite stores: hosted and QRIS evidence stays review-only and deduplicates',async t=>{
 const f=setup(t);
 for(const [sku,owner,orderId,mode,ref,attempt] of [['basic','111111','INV1','hosted','R1','A1'],['pro','222222','INV2','qris','R2','A2']]){
  await seed(f,{sku,owner,orderId,mode,ref,attempt});
  const input={owner,orderId,now:at+4000};
  assert.equal((await captureOfficialDanaObservation(f.env,{...input,owner:'333333'})).result,'review_required');
  const first=await captureOfficialDanaObservation(f.env,input);
  assert.equal(first.result,'observation_retained');assert.equal(first.authorization,'not_granted');assert.equal(first.commercialEntitlement,false);
  assert.equal((await captureOfficialDanaObservation(f.env,{...input,now:at+5000})).duplicate,true);
 }
 assert.equal(f.finance.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,2);
 for(const table of ['company_credit_terms','company_official_settlement_fixture','company_subscription_receipt_fixture','company_checkpoint_journal'])assert.equal(f.finance.prepare('SELECT count(*) n FROM '+table).get().n,0);
});
test('different invoice expiry and second dispatched attempt cannot be handed off',async t=>{
 const f=setup(t);
 await seed(f,{sku:'basic',owner:'111111',orderId:'INV1',mode:'hosted',ref:'R1',attempt:'A1',expiry:at+899999});
 assert.equal((await captureOfficialDanaObservation(f.env,{owner:'111111',orderId:'INV1',now:at+4000})).result,'review_required');
 await seed(f,{sku:'pro',owner:'222222',orderId:'INV2',mode:'qris',ref:'R2',attempt:'A2'});
 f.dana.prepare('INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('A3','INV2','merchant','client','hosted','2026-12-09','CREATE-A3','12345','{}','{}','/fixture',at+900000,at,at);
 f.dana.prepare("UPDATE dana_sandbox_attempts SET state='dispatched' WHERE id='A3'").run();
 assert.equal((await captureOfficialDanaObservation(f.env,{owner:'222222',orderId:'INV2',now:at+4000})).result,'review_required');
 assert.equal(f.finance.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,0);
});
test('official invoice forward handoff locks amount and owner, no payment or grant',async t=>{
 const f=setup(t);const input={owner:'111111',orderId:'INV-A',sku:'basic',now:at,expiresAtMs:at+900000,marginInputs};
 await createOfficialInvoiceFixture(f.env,input);
 const req={owner:input.owner,orderId:input.orderId,now:at+1};
 assert.equal((await registerOfficialDanaInvoice(f.env,{...req,owner:'222222'})).result,'review_required');
 assert.equal((await registerOfficialDanaInvoice(f.env,{...req,now:input.expiresAtMs})).result,'review_required');
 assert.equal((await registerOfficialDanaInvoice({...f.env,DANA_SANDBOX_DB:f.env.COMPANY_FINANCE_FIXTURE_DB},req)).result,'review_required');
 for(let n=0;n<2;n++)assert.equal((await registerOfficialDanaInvoice(f.env,req)).result,'sandbox_invoice_registered');
 const row=f.dana.prepare('SELECT * FROM dana_sandbox_invoices').get();assert.equal(row.amount_idr,73381);assert.equal(row.owner_id,input.owner);assert.equal(row.created_at,at);assert.equal(row.expires_at,input.expiresAtMs);
 assert.equal(f.dana.prepare('SELECT count(*) n FROM dana_sandbox_invoices').get().n,1);
 assert.equal(f.dana.prepare('SELECT count(*) n FROM dana_sandbox_attempts').get().n,0);
 assert.equal(f.finance.prepare('SELECT count(*) n FROM company_credit_terms').get().n,0);
});

test('finance inbox refuses new paid evidence after refund claim, retains prior review-only record',async t=>{
 const f=setup(t);
 for(const [sku,owner,orderId,mode,ref,attempt] of [['basic','111111','INV1','hosted','R1','A1'],['pro','222222','INV2','qris','R2','A2']]){
  await seed(f,{sku,owner,orderId,mode,ref,attempt});const input={owner,orderId,now:at+4000};
  if(mode==='hosted')assert.equal((await captureOfficialDanaObservation(f.env,input)).result,'observation_retained');
  f.dana.prepare('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?)').run(orderId,attempt,'merchant','client',ref,'REFUND-'+orderId,Number(officialPlan(sku).priceIdr),at+4000);
  assert.equal((await captureOfficialDanaObservation(f.env,{...input,now:at+5000})).result,'review_required');
 }
 assert.equal(f.finance.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,1);
 assert.equal(f.finance.prepare('SELECT disposition FROM company_dana_observation_inbox_fixture').get().disposition,'review_required');
 for(const table of ['company_credit_terms','company_official_settlement_fixture','company_subscription_receipt_fixture','company_checkpoint_journal'])assert.equal(f.finance.prepare('SELECT count(*) n FROM '+table).get().n,0);
});
