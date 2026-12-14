import test from 'node:test';
import assert from 'node:assert/strict';
import {handleOwnCompanyAccount} from '../src/company-customer-account-offline.js';

const origin='https://qa.example.invalid';
const env=()=>({BOR_COMPANY_CUSTOMER_OFFLINE_ENABLED:'true',BOR_COMPANY_CUSTOMER_ORIGIN:origin,DB:{},BILLING_DB:{},BILLING_SHADOW_DB:{},DANA_SANDBOX_DB:{}});
const user={id:'111111'};
const request=path=>new Request(origin+path,{headers:{Origin:origin,'Sec-Fetch-Site':'same-origin'}});
const db={prepare(){}};
test('consolidated DANA transaction adapter cannot disclose after session revocation',async()=>{
 const e=env();let active=true,reads=0;
 const result=await handleOwnCompanyAccount(request('/api/account/transactions'),e,{
  getSession:async()=>active?user:null,limitAccount:async()=>true,clock:()=>1000,openIsolatedDb:async()=>db,
  readTransactions:async(_db,owner,now)=>{assert.equal(owner,user.id);assert.equal(now,1000);reads++;active=false;return [{reference:'synthetic-private'}]}
 });
 assert.equal(reads,1);assert.equal(result.status,401);assert.equal((await result.text()).includes('synthetic-private'),false);
});
test('consolidated credit adapter rejects a DANA sandbox binding before disclosure',async()=>{
 const e=env();e.DANA_SANDBOX_DB=db;let reads=0;
 const result=await handleOwnCompanyAccount(request('/api/account/subscription'),e,{
  getSession:async()=>user,limitAccount:async()=>true,clock:()=>1000,openIsolatedDb:async()=>db,
  readCredits:async()=>{reads++;return {plan:'basic'}}
 });
 assert.equal(reads,0);assert.equal(result.status,503);
});
test('consolidated custom credit adapter rechecks session after the read',async()=>{
 const e=env();let active=true;
 const result=await handleOwnCompanyAccount(request('/api/account/subscription'),e,{
  getSession:async()=>active?user:null,limitAccount:async()=>true,clock:()=>1000,openIsolatedDb:async()=>db,
  readCredits:async()=>{active=false;return {plan:'basic'}}
 });
 assert.equal(result.status,401);
});
