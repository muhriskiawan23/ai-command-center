import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runCompanyFinanceDailyCheckpoint} from '../src/company-finance-daily-checkpoint.js';
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
import {quoteSubscription} from '../src/company-finance-projection-offline.js';
const origin='https://finance.example.test';
test('integrated database, admin CSV and own account boundaries',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(readFileSync(new URL('../evaluation/company-expense-ledger-offline.sql',import.meta.url),'utf8'));
  const add=db.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)');
  const receipts=db.prepare('INSERT INTO company_subscription_receipt_fixture VALUES(?,?,?,?,?)');
  for(const [owner,sku,price,credits,budget] of [['111111','basic','3990000','500','500000'],['222222','pro','9990000','2000','2000000']]){
   const orderId='o'+owner;
   const quote=quoteSubscription({plan:{sku,version:'v1',effectiveAtMs:0,priceMicroUsd:price,credits,maxProviderMicroUsd:budget,maxCostMicroUsdPerCredit:'1000'},orderId,userId:owner,issuedAtMs:0,expiresAtMs:1000,fxMicroIdrPerUsd:'16000000000',fxSource:'test'});
   const record={quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId,amountIdr:quote.amountIdr,reference:'r'+owner,paidAtMs:50},term:{startMs:50,endMs:2592000050}};
   receipts.run(orderId,owner,'r'+owner,50,JSON.stringify(record));
   add.run('t'+owner,orderId,owner,sku,50,2592000050,Number(budget));
  }
  db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('test','free1','job1','free','v1',60,1234,0);
  let queries=0;
  const adapter={prepare(sql){const exec=(args)=>({async first(){queries++;return db.prepare(sql).get(...args)},async all(){queries++;return {success:true,results:db.prepare(sql).all(...args)}},async run(){queries++;return db.prepare(sql).run(...args)}});return {...exec([]),bind(...args){return exec(args)}}},async batch(stmts){db.exec('BEGIN');try{const out=[];for(const stmt of stmts)out.push(await stmt.all());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};
  const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,CHAT_LIMITER:{limit:async()=>({success:true})}};
  const call=(path,id,patch={},headers={})=>dispatchCompanyFinance(new Request(origin+path,{headers}),{...env,...patch},{getSession:async()=>id?{id}:null,clock:()=>100});
  assert.equal((await call('/admin/finance','999999',{BOR_COMPANY_FINANCE_RUNTIME_MODE:'off'})).status,404);
  assert.equal((await call('/admin/finance/report.csv','111111')).status,403);
  assert.equal((await call('/admin/finance',null)).status,401);
  assert.equal((await call('/api/account/transactions?user_id=222222','111111')).status,403);
  assert.equal(queries,0);
  const account=await (await call('/api/account/subscription','111111')).json();
  assert.equal(account.subscription.plan,'basic');assert.equal(account.transactionsAvailable,true);
  const history=await (await call('/api/account/transactions','111111',{}, {'X-User-Id':'222222'})).json();
  assert.equal(history.transactions[0].orderId,'o111111');
  assert.doesNotMatch(JSON.stringify(history),/222222|cost_micro|provider|receipt_ref/);
  const csv=await call('/admin/finance/report.csv','999999');
  assert.equal(csv.status,200);assert.match(csv.headers.get('Content-Type'),/text\/csv/);
  assert.match(csv.headers.get('Cache-Control'),/no-store/);
  const body=await csv.text();assert.match(body,/freeMicroUsd,1234/);assert.match(body,/collectedMicroUsd,13980000/);
  assert.doesNotMatch(body,/111111|222222|o111111/);
  assert.equal((await call('/admin/finance','999999',{DB:adapter})).status,503);
  assert.equal((await call('/api/account/transactions','111111',{BOR_COMPANY_FINANCE_FIXTURE_NAME:'wrong'})).status,503);
  const jobEnv={...env,BOR_COMPANY_FINANCE_DAILY_ENABLED:'true'};
  const scheduled=86400000+12345,cutoff=61200000;
  assert.deepEqual(await runCompanyFinanceDailyCheckpoint(env,scheduled),{enabled:false});
  assert.equal((await runCompanyFinanceDailyCheckpoint(jobEnv,scheduled)).cutoffMs,cutoff);
  await runCompanyFinanceDailyCheckpoint(jobEnv,scheduled+1);
  // A missing trigger must roll back the next checkpoint, not certify a partial journal.
  db.exec('DROP TRIGGER company_checkpoint_post');
  await assert.rejects(()=>runCompanyFinanceDailyCheckpoint(jobEnv,scheduled+86400000));
  assert.equal(db.prepare('SELECT count(*) n FROM company_finance_daily_checkpoint').get().n,1);
  const originalBatch=adapter.batch;
  adapter.batch=async stmts=>{
   const result=await originalBatch(stmts);
   result[1].success=false;
   return result;
  };
  await assert.rejects(()=>runCompanyFinanceDailyCheckpoint(jobEnv,scheduled),/invalid report/);
  assert.equal((await call('/admin/finance/report.csv','999999')).status,503);
  adapter.batch=originalBatch;
  // Even a successful SQL transaction must not report success on an unconfirmed transport response.
  adapter.batch=async stmts=>{
   const result=await originalBatch(stmts);
   if(stmts.length===2&&result[1]?.results?.[0]?.confirmed==='true')result[0].success=false;
   return result;
  };
  await assert.rejects(()=>runCompanyFinanceDailyCheckpoint(jobEnv,scheduled),/checkpoint unconfirmed/);
  adapter.batch=originalBatch;
  assert.equal((await runCompanyFinanceDailyCheckpoint(jobEnv,scheduled)).cutoffMs,cutoff);
  assert.equal(db.prepare('SELECT count(*) n FROM company_finance_daily_checkpoint').get().n,1);
  const checkpoint=JSON.parse(db.prepare('SELECT snapshot_json FROM company_finance_daily_checkpoint').get().snapshot_json);
  assert.equal(checkpoint.collectedMicroUsd,'13980000');assert.equal(checkpoint.dataThroughMs,cutoff-1);
  assert.equal((await call('/admin/finance/trial-balance.csv','111111')).status,403);
  const trial=await call('/admin/finance/trial-balance.csv','999999');
  assert.equal(trial.status,200);assert.match(trial.headers.get('Cache-Control'),/no-store/);
  const trialCsv=await trial.text();
  assert.match(trialCsv,/payment_clearing,13980000,0/);
  assert.match(trialCsv,/provider_expense_free,1234,0/);
  assert.doesNotMatch(trialCsv,/111111|222222|o111111/);

  db.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('test','late1','latejob','free','v1',61,1,0);
  await assert.rejects(()=>runCompanyFinanceDailyCheckpoint(jobEnv,scheduled),/reconciliation required/);
  assert.throws(()=>db.exec('DELETE FROM company_finance_daily_checkpoint'));

 }finally{db.close()}
});
