import test from 'node:test';
import assert from 'node:assert/strict';
import {createDokuAutomationPlanResolver} from '../src/doku-automation-plan.js';
const owner='123456', t=1000;
const valid={accountId:owner,status:'active',sku:'basic',startsAtMs:0,expiresAtMs:2000};
const resolver=term=>createDokuAutomationPlanResolver({readSubscription:async id=>{assert.equal(id,owner);return term;},clock:()=>t});
test('verified current Basic and Pro, no assumed plan',async()=>{
 assert.equal(await resolver(valid)(owner),'basic');
 assert.equal(await resolver({...valid,sku:'pro'})(owner),'pro');
 for(const term of [null,{...valid,sku:'free'},{...valid,status:'revoked'},{...valid,expiresAtMs:t},{...valid,startsAtMs:t+1}])
  assert.equal(await resolver(term)(owner),null);
});
test('cross-account, unavailable data and missing trusted dependency fail closed',async()=>{
 await assert.rejects(resolver({...valid,accountId:'999999'})(owner));
 await assert.rejects(resolver(undefined)(owner));
 assert.equal(await resolver(valid)('invalid'),null);
 assert.throws(()=>createDokuAutomationPlanResolver());
});
