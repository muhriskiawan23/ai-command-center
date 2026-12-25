import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountPlanReader} from '../src/doku-account-read.js';
const id='123456';
const req=(path='/api/account/plan',init)=>new Request('https://bor.example'+path,init);
const setup=(patch={})=>createAccountPlanReader({enabled:true,getSession:async()=>({id}),readSubscription:async()=>null,clock:()=>100,...patch});
test('disabled, unauthenticated and cross-origin requests are denied',async()=>{
 assert.equal((await setup({enabled:false})(req())).status,404);
 assert.equal((await setup({getSession:async()=>null})(req())).status,401);
 assert.equal((await setup()(req('/api/account/plan?accountId=999999'))).status,403);
 assert.equal((await setup()(req('/api/account/plan',{headers:{Origin:'https://evil.example'}}))).status,403);
 assert.equal((await setup()(req('/api/account/plan',{method:'POST'}))).status,405);
});
test('free account and owner-bound active subscription',async()=>{
 const free=await (await setup()(req())).json();
 assert.equal(free.plan,'free');assert.equal(free.quotaBytes,100000000);
 const subscription={accountId:id,sku:'basic',status:'active',startsAtMs:1,expiresAtMs:200};
 const paid=await (await setup({readSubscription:async owner=>{assert.equal(owner,id);return subscription}})(req())).json();
 assert.equal(paid.plan,'basic');assert.equal(paid.expiresAtMs,200);assert.equal(paid.creditsRemaining,null);
 assert.equal(paid.checkoutEnabled,false);
 assert.equal((await setup({readSubscription:async()=>({...subscription,accountId:'999999'})})(req())).status,503);
});
test('revoked session and unavailable storage fail closed',async()=>{
 let calls=0;
 assert.equal((await setup({getSession:async()=>++calls===1?{id}:null})(req())).status,401);
 assert.equal((await setup({readSubscription:async()=>undefined})(req())).status,503);
 assert.equal((await setup({readSubscription:async()=>{throw Error('private database error')}})(req())).status,503);
});
