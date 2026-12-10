import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {captureOfficialDanaObservation} from '../src/company-dana-observation-inbox.js';
const at=1796817257245,expiry=at+900000;
function setup(t){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('PRAGMA foreign_keys=ON');
 for(const f of ['company-expense-ledger-offline.sql','company-official-invoice-offline.sql','company-dana-observation-inbox-offline.sql'])sqlite.exec(readFileSync(new URL('../evaluation/'+f,import.meta.url),'utf8'));
 sqlite.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('INV1','111111','basic','official-20261209-v1',at,expiry,73381,3990000,500000);
 const finance={prepare(sql){const ex=args=>({async first(){return sqlite.prepare(sql).get(...args)},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}}}});return {...ex([]),bind(...args){return ex(args)}}},async batch(){throw Error('unused')}};
 const row={invoice_id:'INV1',owner_id:'111111',merchant_id:'merchant',client_id:'client',amount_idr:73381,invoice_amount:73381,state:'matched_paid_candidate',notice_status:'00',attempt_state:'reference_bound',attempt_id:'A1',provider_reference:'R1',mode:'hosted',other_attempts:0,refund_claims:0,paid_at_ms:at+1000,created_at:at,invoice_created:at,invoice_expiry:expiry,attempt_expiry:expiry,claimed_at:at+2000,completed_at:at+3000};
 const dana={prepare(sql){assert.match(sql,/i\.owner_id=\?/);return{bind(...args){assert.deepEqual(args,['INV1','111111','merchant','client']);return{first:async()=>({...row})}}}}};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED:'true',BOR_COMPANY_DANA_INBOX_ENABLED:'true',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:finance,DANA_SANDBOX_DB:dana,DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_MERCHANT_ID:'merchant',DANA_SANDBOX_CLIENT_ID:'client'};
 const input={owner:'111111',orderId:'INV1',now:at+4000};
 return {sqlite,row,env,input};
}
test('retains observation once; never creates a term, ledger or payment receipt',async t=>{
 const {sqlite,row,env,input}=setup(t);
 assert.equal((await captureOfficialDanaObservation({},input)).result,'review_required');
 assert.equal((await captureOfficialDanaObservation(env,{...input,owner:'222222'})).result,'review_required');
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'observation_retained');
 assert.equal((await captureOfficialDanaObservation(env,{...input,now:input.now+100})).duplicate,true);
 row.provider_reference='OTHER';
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'review_required');
 for(const table of ['company_credit_terms','company_official_settlement_fixture','company_subscription_receipt_fixture','company_checkpoint_journal'])assert.equal(sqlite.prepare('SELECT count(*) n FROM '+table).get().n,0);
 assert.equal(sqlite.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,1);
 assert.throws(()=>sqlite.exec('DELETE FROM company_dana_observation_inbox_fixture'));
 assert.throws(()=>sqlite.exec("UPDATE company_dana_observation_inbox_fixture SET disposition='paid'"));
});
test('mismatched quote window or competing attempt remains held; outage permits retry',async t=>{
 const {sqlite,row,env,input}=setup(t);
 row.invoice_expiry=expiry+1;
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'review_required');
 row.invoice_expiry=expiry;row.other_attempts=1;
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'review_required');
 row.other_attempts=0;row.refund_claims=1;
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'review_required');
 row.refund_claims=0;
 assert.equal((await captureOfficialDanaObservation({...env,DANA_SANDBOX_DB:{prepare(){throw Error('offline')}}},input)).result,'review_required');
 assert.equal(sqlite.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,0);
 assert.equal((await captureOfficialDanaObservation(env,input)).result,'observation_retained');
});

test('reverse handoff requires explicit invoice fixture enablement before database access',async t=>{
 const {sqlite,env,input}=setup(t);
 for(const flag of [undefined,'false',true]){
  const r=await captureOfficialDanaObservation({...env,BOR_COMPANY_OFFICIAL_INVOICE_FIXTURE_ENABLED:flag},input);
  assert.equal(r.result,'review_required');
 }
 assert.equal(sqlite.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,0);
});
test('reverse handoff rejects inconsistent trusted invoice readback before DANA access',async t=>{
 const {sqlite,env,input}=setup(t);
 const original=env.COMPANY_FINANCE_FIXTURE_DB;
 for(const patch of [{price_micro_usd:1},{issued_ms:at-1},{sku:'unknown'},{grant_units:1}]){
  let reads=0;
  const finance={...original,prepare(sql){
   if(!sql.startsWith('SELECT * FROM company_official_invoice_fixture'))return original.prepare(sql);
   return {bind(...args){return{async first(){return {...await original.prepare(sql).bind(...args).first(),...patch}}}}};
  }};
  const r=await captureOfficialDanaObservation({...env,COMPANY_FINANCE_FIXTURE_DB:finance,DANA_SANDBOX_DB:{prepare(){reads++;return env.DANA_SANDBOX_DB.prepare('i.owner_id=?')}}},input);
  assert.equal(r.result,'review_required');assert.equal(reads,0,JSON.stringify(patch));
 }
 assert.equal(sqlite.prepare('SELECT count(*) n FROM company_dana_observation_inbox_fixture').get().n,0);
});
