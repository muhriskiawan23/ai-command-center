import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryEntitlement,canReserveUpload,sandboxGrantTerms} from '../src/doku-entitlement-core.js';
const nowMs=1000;
const subscription={sku:'pro',status:'active',startsAtMs:0,expiresAtMs:2000};
test('guest cannot access Library even with subscription',()=>assert.deepEqual(libraryEntitlement({authenticated:false,subscription,nowMs}),{plan:'guest',library:false,quotaBytes:0}));
test('active paid plans and free quotas',()=>{
 for(const [sku,quotaBytes] of [['basic',2000000000],['pro',5000000000]]) assert.deepEqual(libraryEntitlement({authenticated:true,subscription:{...subscription,sku},nowMs}),{plan:sku,library:true,quotaBytes});
 assert.equal(libraryEntitlement({authenticated:true,nowMs}).quotaBytes,100000000);
});
test('expiry downgrades and blocks new uploads over quota',()=>{
 const e=libraryEntitlement({authenticated:true,subscription,nowMs:2000});
 assert.equal(e.plan,'free');assert.equal(canReserveUpload(e,200000000,1),false);
 assert.equal(canReserveUpload(e,99999999,1),true);
 assert.equal(canReserveUpload(e,99999999,2),false);
 assert.equal(canReserveUpload(e,0,-1),false);
});
test('sandbox grant terms match approved catalog',()=>{
 assert.deepEqual(sandboxGrantTerms('basic'),{credits:1000,periodDays:30,quotaBytes:2000000000});
 assert.deepEqual(sandboxGrantTerms('pro'),{credits:2500,periodDays:30,quotaBytes:5000000000});
});
