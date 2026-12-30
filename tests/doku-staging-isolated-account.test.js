import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountPlanReader} from '../src/doku-account-read.js';
test('isolated synthetic account can read free plan without production auth storage',async()=>{
 const accountId='999999999999999999';
 const read=createAccountPlanReader({enabled:true,getSession:async()=>({id:accountId}),readSubscription:async id=>{assert.equal(id,accountId);return null;}});
 const response=await read(new Request('https://staging.invalid/api/account/plan'),{});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.plan,'free');
 assert.equal(body.quotaBytes,100000000);
 assert.equal(body.checkoutEnabled,false);
});
