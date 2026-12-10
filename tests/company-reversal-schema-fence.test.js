import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
import {openCompanyFinanceReportFixture} from '../src/company-finance-fixture-db.js';
const origin='https://finance.example.test',at=1796817257245;
function setup(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 const load=p=>db.exec(readFileSync(new URL('../evaluation/'+p,import.meta.url),'utf8'));
 load('company-expense-ledger-offline.sql');
 let reads=0;
 const adapter={prepare(q){const ex=a=>({first:async()=>{reads++;return db.prepare(q).get(...a)??null},all:async()=>{reads++;return {success:true,results:db.prepare(q).all(...a)}}});return {...ex([]),bind(...a){return ex(a)}}},async batch(stmts){const out=[];for(const s of stmts)out.push(await s.all());return out}};
 const env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:adapter,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,CHAT_LIMITER:{limit:async()=>({success:true})}};
 const flags={BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED:'true',BOR_COMPANY_REVERSAL_REPORT_ENABLED:'true'};
 const call=(path,id,patch={},headers={},method='GET')=>dispatchCompanyFinance(new Request(origin+path,{headers,method}),{...env,...patch},{getSession:async()=>id?{id}:null,clock:()=>at+10000});
 return {db,load,adapter,env,flags,call,reads:()=>reads};
}
test('schema and flags agree before any report; partial schema and disabled flags fail closed',async t=>{
 const f=setup(t);
 assert.equal(await openCompanyFinanceReportFixture(f.env,'legacy'),f.adapter);
 await assert.rejects(()=>openCompanyFinanceReportFixture({...f.env,...f.flags},'review'));
 assert.equal((await f.call('/admin/finance','999999')).status,200);
 f.load('company-official-invoice-offline.sql');f.load('company-official-reversal-offline.sql');
 for(const path of ['/admin/finance','/admin/finance/report.csv','/admin/finance/trial-balance.csv','/api/account/subscription','/api/account/transactions']){
  assert.equal((await f.call(path,path.startsWith('/admin/')?'999999':'111111')).status,503);
  assert.equal((await f.call(path,path.startsWith('/admin/')?'999999':'111111',f.flags)).status,503);
 }
 f.load('company-reversal-register-offline.sql');
 assert.equal(await openCompanyFinanceReportFixture({...f.env,...f.flags},'review'),f.adapter);
 await assert.rejects(()=>openCompanyFinanceReportFixture(f.env,'legacy'));
 assert.equal((await f.call('/admin/finance','999999',f.flags)).status,200);
 assert.equal((await f.call('/admin/finance/trial-balance.csv','999999',f.flags)).status,503);
});
test('review routes keep authorization and account isolation; turning both flags off never shows legacy balance',async t=>{
 const f=setup(t);for(const p of ['company-official-invoice-offline.sql','company-official-reversal-offline.sql','company-reversal-register-offline.sql'])f.load(p);
 const expiry=at+900000,paid=at+1;
 f.db.prepare('INSERT INTO company_official_invoice_fixture VALUES(?,?,?,?,?,?,?,?,?)').run('INV1','111111','basic','official-20261209-v1',at,expiry,73381,3990000,500000);
 f.db.prepare('INSERT INTO company_official_settlement_fixture VALUES(?,?,?,?,?,?)').run('INV1','111111','PAY1',73381,paid,'synthetic_merchant_fixture');
 f.db.prepare('INSERT INTO company_official_reversal_fixture VALUES(?,?,?,?,?,?,?,?)').run('INV1','111111','PAY1','REV1','refund',73381,paid+1,'synthetic_reversal_fixture');
 assert.equal((await f.call('/admin/finance','111111',f.flags)).status,403);
 assert.equal((await f.call('/admin/finance',null,f.flags)).status,401);
 assert.equal((await f.call('/api/account/subscription?user_id=222222','111111',f.flags)).status,403);
 assert.equal((await f.call('/admin/finance','999999',f.flags,{Origin:'https://evil.test'})).status,403);
 assert.equal((await f.call('/admin/finance','999999',f.flags,{},'POST')).status,405);
 assert.equal(f.reads(),0);
 const a=await f.call('/api/account/subscription','111111',f.flags,{'X-User-Id':'222222'});assert.equal(a.status,200);assert.match(a.headers.get('cache-control'),/no-store/);assert.equal((await a.json()).subscription.credits.available,0);
 const h=await f.call('/api/account/transactions','111111',f.flags);assert.equal((await h.json()).transactions[0].status,'reversal_review');
 const other=await f.call('/api/account/transactions','222222',f.flags);assert.deepEqual((await other.json()).transactions,[]);
 const csv=await f.call('/admin/finance/report.csv','999999',f.flags);assert.equal(csv.status,200);const body=await csv.text();assert.match(body,/grossReceiptsMicroUsd,3990000/);assert.match(body,/adjustedRevenueMicroUsd,0/);assert.doesNotMatch(body,/INV1|PAY1|REV1|111111/);
 assert.equal((await f.call('/api/account/subscription','111111')).status,503);
 assert.equal((await f.call('/admin/finance/report.csv','999999')).status,503);
 assert.equal(f.db.prepare('SELECT count(*) n FROM company_checkpoint_journal').get().n,0);
});

test('finance and DANA bindings must not alias even before attestation reads',async t=>{
 const f=setup(t);
 await assert.rejects(()=>openCompanyFinanceReportFixture({...f.env,DANA_SANDBOX_DB:f.adapter},'legacy'),/isolated binding required/);
 assert.equal(f.reads(),0);
 assert.equal((await f.call('/admin/finance','999999',{DANA_SANDBOX_DB:f.adapter})).status,503);
 assert.equal(f.reads(),0);
 assert.equal(await openCompanyFinanceReportFixture({...f.env,DANA_SANDBOX_DB:{}},'legacy'),f.adapter);
});


test('legacy finance report fails closed on unsuccessful D1 batch despite returned rows',async t=>{
 const f=setup(t);
 const original=f.adapter.batch.bind(f.adapter);
 f.adapter.batch=async statements=>{
  const result=await original(statements);
  return result.map((row,index)=>index===0?{...row,success:false}:row);
 };
 assert.equal((await f.call('/admin/finance','999999')).status,503);
 assert.equal((await f.call('/admin/finance/report.csv','999999')).status,503);
});
