import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quoteSubscription,projectOwnSubscriptionTransactions} from '../src/company-finance-projection-offline.js';
import {handleOwnCompanyAccount} from '../src/company-customer-account-offline.js';
const origin='https://bor.example.test',now=100;
const env={BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin};
const fixture=(userId,orderId,reference,sku='basic',paidAtMs=50)=>{
 const plan={sku,version:'v1',effectiveAtMs:0,priceMicroUsd:sku==='basic'?'3990000':'9990000',maxProviderMicroUsd:sku==='basic'?'500000':'2000000',credits:sku==='basic'?'500':'2000',maxCostMicroUsdPerCredit:'1000'};
 const quote=quoteSubscription({plan,orderId,userId,issuedAtMs:0,expiresAtMs:1000,fxMicroIdrPerUsd:'16000000000',fxSource:'fixture'});
 return {quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId,amountIdr:quote.amountIdr,reference,paidAtMs},term:{startMs:paidAtMs,endMs:paidAtMs+2592000000}};
};
test('own history projection limits fields, handles replay and excludes future/other records',()=>{
 const a=fixture('111111','orderA','privateA'),b=fixture('222222','orderB','privateB','pro'),future=fixture('111111','future','privateC','basic',101);
 const records=[a,b,a,future];
 const rows=projectOwnSubscriptionTransactions({records,userId:'111111',asOfMs:now});
 assert.deepEqual(rows,[{orderId:'orderA',plan:'basic',paidAtMs:50,amountIdr:'63840',status:'settled',currency:'IDR'}]);
 assert.doesNotMatch(JSON.stringify(rows),/private|orderB|provider|rate|userId|future/);
 assert.throws(()=>projectOwnSubscriptionTransactions({records:[a,{...a,payment:{...a.payment,reference:'changed'}}],userId:'111111',asOfMs:now}));
});
test('transaction endpoint refuses unauthorized reads and wrong-owner adapter responses',async()=>{
 const a=fixture('111111','orderA','privateA'),b=fixture('222222','orderB','privateB','pro');
 let reads=0;
 const call=(id,path='/api/account/transactions',options={},overrides={})=>handleOwnCompanyAccount(new Request(origin+path,options),env,{getSession:async()=>id?{id}:null,openIsolatedDb:async()=>({prepare(){throw Error('unexpected query')}}),limitAccount:async()=>true,clock:()=>now,readOwnPaymentRecords:async(db,owner)=>{reads++;return owner==='111111'?[a,a]:[b]},...overrides});
 assert.equal((await call(null)).status,401);
 assert.equal((await call('111111','/api/account/transactions?user_id=222222')).status,403);
 assert.equal((await call('111111',undefined,{method:'POST'})).status,405);
 assert.equal((await call('111111',undefined,{headers:{Origin:'https://evil.test'}})).status,403);
 assert.equal((await call('111111',undefined,{}, {limitAccount:async()=>false})).status,429);
 assert.equal(reads,0);
 const ok=await call('111111',undefined,{headers:{'X-User-Id':'222222','X-Admin':'true'}});
 assert.equal(ok.status,200);
 assert.match(ok.headers.get('Cache-Control'),/no-store/);
 const body=await ok.json();assert.equal(body.transactions.length,1);assert.equal(body.transactions[0].orderId,'orderA');
 assert.doesNotMatch(JSON.stringify(body),/orderB|privateA|provider|rate|userId/);
 assert.equal((await (await call('222222')).json()).transactions[0].orderId,'orderB');
 const mixed=await call('111111',undefined,{}, {readOwnPaymentRecords:async()=>[a,b]});
 assert.equal(mixed.status,503);assert.doesNotMatch(await mixed.text(),/orderB|privateB/);
 assert.equal((await call('111111',undefined,{}, {readOwnPaymentRecords:undefined})).status,503);
});
