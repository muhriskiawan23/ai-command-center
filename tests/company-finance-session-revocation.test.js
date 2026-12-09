import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleCompanyFinanceAdmin} from '../src/company-finance-admin-offline.js';
import {handleOwnCompanyAccount} from '../src/company-customer-account-offline.js';
const origin='https://finance.example.test';
const env={BOR_COMPANY_FINANCE_ADMIN_ENABLED:'true',BOR_COMPANY_FINANCE_ADMIN_ORIGIN:origin,BOR_COMPANY_FINANCE_ADMIN_IDS:'999999',BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin};
const snapshot={mode:'synthetic_projection_only',freeMicroUsd:'1',basicMicroUsd:'2',proMicroUsd:'3',collectedMicroUsd:'4',earnedMicroUsd:'1',deferredMicroUsd:'3'};
const trial=[{account:'payment_clearing',debit:'4',credit:'0'},{account:'deferred_subscription_revenue',debit:'0',credit:'4'}];
test('finance admin refuses revoked original session or removed allowlist at admission or disclosure',async()=>{
 for(const path of ['/admin/finance','/admin/finance/report.csv','/admin/finance/trial-balance.csv']){
  for(const stage of ['admission','read','allowlist','other-session','valid']){
   const cfg={...env};let identity='999999',reads=0;
   const onRead=()=>{reads++;if(stage==='read')identity=null;if(stage==='allowlist')cfg.BOR_COMPANY_FINANCE_ADMIN_IDS='888888';if(stage==='other-session')identity='888888';};
   const r=await handleCompanyFinanceAdmin(new Request(origin+path),cfg,{getSession:async()=>identity?{id:identity}:null,limitAdmin:async()=>{if(stage==='admission')identity=null;return true},readProjection:async()=>{onRead();return snapshot},readTrialBalance:async()=>{onRead();return trial}});
   assert.equal(r.status,stage==='valid'?200:stage==='allowlist'?403:401);
   if(stage==='admission')assert.equal(reads,0);
   if(stage!=='valid')assert.equal(await r.text(),'Admin finance unavailable');
   assert.match(r.headers.get('Cache-Control'),/no-store/);
  }
 }
});
test('customer finance cannot disclose after revocation or changed owner',async()=>{
 for(const path of ['/api/account/subscription','/api/account/transactions']){
  for(const stage of ['admission','read','other-session','valid']){
   let identity='111111',reads=0,opens=0;
   const onRead=()=>{reads++;if(stage==='read')identity=null;if(stage==='other-session')identity='222222';};
   const db={prepare(){return {bind(){return {async all(){onRead();return {results:[{user_id:'111111',sku:'basic',starts_ms:0,ends_ms:2592000000,grant_units:500000,held_units:0,spent_units:0,remaining_units:500000}]}}}}}}};
   const r=await handleOwnCompanyAccount(new Request(origin+path),env,{getSession:async()=>identity?{id:identity}:null,limitAccount:async()=>{if(stage==='admission')identity=null;return true},openIsolatedDb:async()=>{opens++;return db},clock:()=>100,readOwnPaymentRecords:async()=>{onRead();return []}});
   assert.equal(r.status,stage==='valid'?200:401);
   if(stage==='admission'){assert.equal(opens,0);assert.equal(reads,0)}
   const body=await r.json();
   if(stage!=='valid')assert.deepEqual(body,{error:'authentication_required'});
   assert.match(r.headers.get('Cache-Control'),/no-store/);
  }
 }
});
