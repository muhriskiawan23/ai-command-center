import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {quoteSubscription} from '../src/company-finance-projection-offline.js';
import {recordSyntheticSubscription} from '../evaluation/company-source-close.js';
import {runCompanyFinanceMonthlyClose,maybeHandleCompanyFinanceMonthlyScheduled,COMPANY_FINANCE_CLOSE_CRON} from '../src/company-finance-monthly-close.js';
const DAY=86400000,OFFSET=25200000,jan=Date.UTC(2024,0,1)-OFFSET,feb=Date.UTC(2024,1,1)-OFFSET,mar=Date.UTC(2024,2,1)-OFFSET;
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON; BEGIN');
 for(const name of ['company-expense-ledger-offline.sql','company-cash-movements-offline.sql','company-source-journal-offline.sql','company-source-close-offline.sql'])raw.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));raw.exec('COMMIT');
 const db={prepare(sql){const stmt=args=>({async first(){return raw.prepare(sql).get(...args)},async all(){return {success:true,results:raw.prepare(sql).all(...args)}}});return {...stmt([]),bind(...args){return stmt(args)}}},async batch(items){raw.exec('BEGIN');try{const r=[];for(const x of items)r.push(await x.all());raw.exec('COMMIT');return r}catch(e){raw.exec('ROLLBACK');throw e}}};
 const add=(id,paid)=>{const quote=quoteSubscription({plan:{sku:'basic',version:'v1',effectiveAtMs:0,priceMicroUsd:'3990000',credits:'500',maxProviderMicroUsd:'500000',maxCostMicroUsdPerCredit:'1000'},orderId:id,userId:'111111',issuedAtMs:paid-1,expiresAtMs:paid+1,fxMicroIdrPerUsd:'16000000000',fxSource:'test'});return recordSyntheticSubscription(raw,{quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:id,amountIdr:quote.amountIdr,reference:'ref-'+id,paidAtMs:paid},term:{startMs:paid,endMs:paid+30*DAY}});};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_MONTHLY_CLOSE_ENABLED:'true',BOR_COMPANY_FINANCE_CLOSE_START_MS:String(jan),BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:db};
 const count=()=>raw.prepare('SELECT count(*) n FROM company_source_period_close').get().n;
 const run=(at=feb,patch={})=>runCompanyFinanceMonthlyClose({...env,...patch},at);
 return {raw,db,env,add,count,run};
}
test('dedicated cron is claimed only by finance handler and is inert unless enabled',async t=>{
 const f=fixture(t),pending=[],ctx={waitUntil(p){pending.push(p)}};
 assert.equal(maybeHandleCompanyFinanceMonthlyScheduled({cron:'7,17,27,37,47,57 * * * *'},f.env,ctx),false);
 const event={cron:COMPANY_FINANCE_CLOSE_CRON,scheduledTime:feb+OFFSET+300000};
 assert.equal(maybeHandleCompanyFinanceMonthlyScheduled(event,{...f.env,BOR_COMPANY_FINANCE_MONTHLY_CLOSE_ENABLED:'false'},ctx),true);assert.equal(pending.length,0);
 assert.equal(maybeHandleCompanyFinanceMonthlyScheduled(event,f.env,ctx),true);assert.equal(pending.length,1);assert.equal((await pending[0]).endMs,feb);assert.equal(f.count(),1);
});
test('explicit initial period, prior month only, no skipped months, idempotent repeat',async t=>{
 const f=fixture(t);f.add('a',feb-10*DAY);
 assert.deepEqual(await f.run(feb,{BOR_COMPANY_FINANCE_RUNTIME_MODE:'off'}),{enabled:false});
 assert.equal((await f.run(feb-1)).closed,false);await assert.rejects(()=>f.run(feb,{BOR_COMPANY_FINANCE_CLOSE_START_MS:undefined}),/initial period/);await assert.rejects(()=>f.run(mar));assert.equal(f.count(),0);
 assert.equal((await f.run()).startMs,jan);assert.equal((await f.run(feb+1)).endMs,feb);assert.equal(f.count(),1);
 assert.equal((await f.run(mar)).startMs,feb);assert.equal(f.count(),2);
 assert.equal(f.raw.prepare("SELECT credit FROM company_source_close_balance WHERE end_ms=? AND account='4100'").get(mar).credit,3990000);
 await assert.rejects(()=>f.run(mar,{BOR_COMPANY_FINANCE_CLOSE_START_MS:String(feb)}));assert.equal(f.count(),2);
});
test('source race, invalid fixture and missing closing trigger abort without period publication',async t=>{
 const f=fixture(t),orig=f.db.batch;f.db.batch=async items=>{f.add('racing',jan+1);return orig(items)};
 await assert.rejects(()=>f.run());assert.equal(f.count(),0);f.db.batch=orig;
 f.raw.exec('DROP TRIGGER company_source_period_post');await assert.rejects(()=>f.run());assert.equal(f.count(),0);
 const g=fixture(t);g.add('a',jan+1);g.raw.exec("DROP TRIGGER company_receipt_fixture_no_update; UPDATE company_subscription_receipt_fixture SET record_json=json_set(record_json,'$.quote.amountIdr','1','$.payment.amountIdr','1')");await assert.rejects(()=>g.run(),/quote amount mismatch/);assert.equal(g.count(),0);
});
test('unconfirmed commit never reports success; retry safely reconciles existing period',async t=>{
 const f=fixture(t);f.add('a',jan+1);const orig=f.db.batch;f.db.batch=async items=>{const r=await orig(items);r[1].success=false;return r};
 await assert.rejects(()=>f.run(),/unconfirmed/);assert.equal(f.count(),1);f.db.batch=orig;assert.equal((await f.run()).closed,true);assert.equal(f.count(),1);
 await assert.rejects(()=>f.run(mar,{DB:f.db}),/isolated binding/);
 f.raw.exec("DROP TRIGGER company_source_close_balance_update; UPDATE company_source_close_balance SET debit=debit+1 WHERE account='1100'");await assert.rejects(()=>f.run());assert.equal(f.count(),1);
});
