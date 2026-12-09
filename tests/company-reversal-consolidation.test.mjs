import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
import {runCompanyFinanceDailyCheckpoint} from '../src/company-finance-daily-checkpoint.js';
import {readOwnReversalAwareCredits} from '../src/company-reversal-correction-offline.js';
import {previewOfficialSubscriptionQuote} from '../src/billing-quote-core.js';
const origin='https://finance.example.test',at=1796817257245;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 for(const p of ['company-expense-ledger-offline.sql','company-official-invoice-offline.sql','company-official-reversal-offline.sql','company-reversal-register-offline.sql'])db.exec(readFileSync(new URL('../evaluation/'+p,import.meta.url),'utf8'));
 db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('INV1','111111','basic','official-20261209-v1',at,at+900000,73381,3990000,500000);
 db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('INV1','111111','PAY1',73381,at+1,'synthetic_merchant_fixture');
 const term=db.prepare('SELECT term_id FROM company_credit_terms').get().term_id;
 db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').run('job1',term,'111111',at+10,1000,'provider','rate');
 db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('provider','usage1','job1','basic','rate',at+100,500,500);
 db.prepare('INSERT INTO company_topup_grant_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('top1','topref',term,'111111',at+200,1000,100000,1000,'v1');
 db.prepare('INSERT INTO company_official_reversal_fixture VALUES(?,?,?,?,?,?,?,?)').run('INV1','111111','PAY1','REV1','refund',73381,at+300,'synthetic_reversal_fixture');
 let identity='999999',onRead=()=>{},reads=0,batchSuccess=true;
 const adapter={prepare(sql){const ex=a=>({first:async()=>{reads++;onRead();return db.prepare(sql).get(...a)??null},all:async()=>{reads++;onRead();return{success:batchSuccess,results:db.prepare(sql).all(...a)}}});return{...ex([]),bind(...a){return ex(a)}}},async batch(stmts){return Promise.all(stmts.map(s=>s.all()))}};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED:'true',BOR_COMPANY_REVERSAL_REPORT_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const call=path=>dispatchCompanyFinance(new Request(origin+path),env,{getSession:async()=>identity?{id:identity}:null,clock:()=>at+500});
 return{db,adapter,env,call,setId:x=>identity=x,onRead:f=>onRead=f,reads:()=>reads,failBatch:()=>batchSuccess=false};
}
test('review balance applies the newer as-of topup, hold and usage rules; current reversal remains frozen',async t=>{
 const f=setup(t);const first=await readOwnReversalAwareCredits(f.adapter,{owner:'111111',now:at+50});
 assert.deepEqual(first.credits,{scale:1000,granted:500000,held:1000,used:0,available:0,frozen:499000});
 const later=await readOwnReversalAwareCredits(f.adapter,{owner:'111111',now:at+250});
 assert.deepEqual(later.credits,{scale:1000,granted:501000,held:0,used:500,available:0,frozen:500500});
});
test('review admin rechecks identity and allowlist before disclosure',async t=>{
 const f=setup(t);f.onRead(()=>f.setId(null));assert.equal((await f.call('/admin/finance/report.csv')).status,401);
 f.setId('999999');f.onRead(()=>f.env.BOR_COMPANY_FINANCE_ADMIN_IDS='888888');assert.equal((await f.call('/admin/finance')).status,403);
});
test('review customer rechecks session after asynchronous transaction and balance reads',async t=>{
 const f=setup(t);for(const p of ['/api/account/subscription','/api/account/transactions']){f.setId('111111');f.onRead(()=>f.setId(null));const r=await f.call(p);assert.equal(r.status,401);assert.deepEqual(await r.json(),{error:'authentication_required'});}
});
test('review blocks unadjusted PDF, monthly and trial exports and scheduled legacy close',async t=>{
 const f=setup(t);for(const p of ['/admin/finance/monthly.csv','/admin/finance/management.pdf','/admin/finance/closed-ledger.pdf','/admin/finance/trial-balance.csv'])assert.equal((await f.call(p)).status,503);
 assert.equal(f.reads(),0);
 await assert.rejects(()=>runCompanyFinanceDailyCheckpoint({...f.env,BOR_COMPANY_FINANCE_DAILY_ENABLED:'true'},at+86400000));
 assert.equal(f.db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n,0);
});
test('review reports fail closed on unconfirmed D1 batch',async t=>{const f=setup(t);f.failBatch();assert.equal((await f.call('/admin/finance/report.csv')).status,503)});
test('official quote stays fixed in IDR across cost FX changes',()=>{
 for(const [sku,amount] of [['basic','73381'],['pro','183727']])for(const rate of ['16000','20000']){
 const q=previewOfficialSubscriptionQuote({sku,fxIdrPerUsd:rate,fxSource:'fixture',issuedAtMs:at,expiresAtMs:at+900000,gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000});assert.equal(q.lockedIdrPreview,amount);assert.equal(q.checkoutEnabled,false);assert.equal(q.commercialActivation,false);
 }
});
