import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {quoteSubscription} from '../src/company-finance-projection-offline.js';
import {recordSyntheticSubscription,closeSyntheticMonth} from '../evaluation/company-source-close.js';
import {readClosedLedger,renderClosedLedgerPdf} from '../src/company-closed-ledger-report.js';
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
const DAY=86400000,offset=25200000,jan=Date.UTC(2024,0,1)-offset,feb=Date.UTC(2024,1,1)-offset,mar=Date.UTC(2024,2,1)-offset;
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON; BEGIN');
 for(const name of ['company-expense-ledger-offline.sql','company-cash-movements-offline.sql','company-source-journal-offline.sql','company-source-close-offline.sql'])raw.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));raw.exec('COMMIT');
 const db={prepare(sql){const stmt=args=>({async first(){return raw.prepare(sql).get(...args)},async all(){return {success:true,results:raw.prepare(sql).all(...args)}}});return {...stmt([]),bind(...args){return stmt(args)}}},async batch(items){raw.exec('BEGIN');try{const r=[];for(const x of items)r.push(await x.all());raw.exec('COMMIT');return r}catch(e){raw.exec('ROLLBACK');throw e}}};
 const cash=(id,at,kind,units)=>raw.prepare('INSERT INTO company_cash_movement_fixture VALUES(?,?,?,?)').run(id,at,kind,units);
 const paid=feb-10*DAY,plan={sku:'basic',version:'v1',effectiveAtMs:0,priceMicroUsd:'3990000',credits:'500',maxProviderMicroUsd:'500000',maxCostMicroUsdPerCredit:'1000'};
 const quote=quoteSubscription({plan,orderId:'private-order',userId:'111111',issuedAtMs:paid-1,expiresAtMs:paid+1,fxMicroIdrPerUsd:'16000000000',fxSource:'test'});
 recordSyntheticSubscription(raw,{quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:quote.orderId,amountIdr:quote.amountIdr,reference:'private-receipt',paidAtMs:paid},term:{startMs:paid,endMs:paid+30*DAY}});
 cash('private-capital',jan+1,'capital',10000000);cash('private-settlement',paid,'merchant_settlement',3990000);
 closeSyntheticMonth(raw,jan,feb,feb);
 raw.prepare('INSERT INTO company_expense_receipts VALUES(?,?,?,?,?,?,?,?)').run('p','private-provider','job','free','v',feb+1,400000,0);cash('private-payment',feb+2,'provider_payment',300000);
 closeSyntheticMonth(raw,feb,mar,mar);
 const origin='https://fixture.example',env={BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_FINANCE_FIXTURE_NAME:'bor-ai-company-finance-fixture',COMPANY_FINANCE_FIXTURE_DB:db,BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_FINANCE_CLOSED_LEDGER_ENABLED:'true',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const call=(id='999999',patch={},getSession=async()=>({id}))=>dispatchCompanyFinance(new Request(origin+'/admin/finance/closed-ledger.pdf'),{...env,...patch},{getSession,clock:()=>mar});return {raw,db,call};
}
test('prior month uses persisted entries, opening and closing balances with no raw references',async t=>{
 const f=fixture(t),p=await readClosedLedger(f.db,mar);assert.equal(p.start,feb);assert.equal(p.end,mar);assert.equal(p.entries.length,3);assert.equal(p.opening['1100'],13990000n);assert.equal(p.closing['1100'],13690000n);assert.equal(p.opening['4100'],-1330000n);assert.equal(p.closing['4100'],-3990000n);assert.equal(p.operating,-300000n);assert.equal(p.financing,0n);
 const pdf=new TextDecoder().decode(renderClosedLedgerPdf(p));assert.match(pdf,/\/Count 13/);assert.match(pdf,/Jurnal umum - transaksi terposting/);assert.match(pdf,/13\.690000/);assert.doesNotMatch(pdf,/private-|111111/);
 const first=await readClosedLedger(f.db,feb);assert.equal(first.opening['1100'],0n);assert.equal(first.financing,10000000n);
 assert.equal((await f.call('111111')).status,403);assert.equal((await f.call('999999',{BOR_COMPANY_FINANCE_CLOSED_LEDGER_ENABLED:'false'})).status,404);assert.equal((await f.call('999999',{DB:f.db})).status,503);
 let n=0;assert.equal((await f.call('999999',{},async()=>++n<3?{id:'999999'}:null)).status,401);
 const res=await f.call();assert.equal(res.status,200);assert.match(res.headers.get('Cache-Control'),/no-store/);assert.equal(res.headers.get('Content-Type'),'application/pdf');
});
test('refuses missing period, unconfirmed batch and corrupted stored closure',async t=>{
 const f=fixture(t);await assert.rejects(()=>readClosedLedger(f.db,Date.UTC(2024,3,1)-offset),/unavailable/);
 const orig=f.db.batch;f.db.batch=async x=>{const r=await orig(x);r[0].success=false;return r};assert.equal((await f.call()).status,503);f.db.batch=orig;
 f.raw.exec("DROP TRIGGER company_source_close_balance_update; UPDATE company_source_close_balance SET debit=debit+1 WHERE account='1100'");await assert.rejects(()=>readClosedLedger(f.db,mar),/unavailable/);assert.equal((await f.call()).status,503);
});
test('journal pagination preserves all rows and running balances',async t=>{
 const f=fixture(t);const p=await readClosedLedger(f.db,mar);const template=p.entries[0];const entries=Array.from({length:60},(_,i)=>({...template,ref:'J-'+String(i+1).padStart(4,'0'),d:'5100',c:'2200',v:1n}));const closing={...p.opening,'5100':p.opening['5100']+60n,'2200':p.opening['2200']-60n};const pdf=new TextDecoder().decode(renderClosedLedgerPdf({...p,entries,closing,operating:0n,financing:0n}));assert.match(pdf,/J-0060/);assert.ok((pdf.match(/\/Type \/Page\b/g)||[]).length>13);
});
