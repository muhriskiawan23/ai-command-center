import test from 'node:test';
import assert from 'node:assert/strict';
import {publicPlanCatalog,accountPlanView} from '../src/doku-account-view.js';
test('public catalog uses approved prices and quotas without checkout',()=>{
 const c=publicPlanCatalog();
 assert.equal(c.checkoutEnabled,false);
 assert.deepEqual(c.plans.map(p=>[p.sku,p.priceUsd,p.credits,p.quotaBytes]),[['free','0',null,100000000],['basic','4.99',1000,2000000000],['pro','11.99',2500,5000000000]]);
});
test('guest, free, paid and expired views',()=>{
 assert.equal(accountPlanView({nowMs:10}).plan,'guest');
 assert.equal(accountPlanView({accountId:'a',nowMs:10}).plan,'free');
 const subscription={accountId:'a',sku:'pro',status:'active',startsAtMs:1,expiresAtMs:20};
 const view=accountPlanView({accountId:'a',subscription,nowMs:10});
 assert.equal(view.plan,'pro');assert.equal(view.quotaBytes,5000000000);
 assert.equal(view.creditsRemaining,null);
 assert.equal(accountPlanView({accountId:'a',subscription,nowMs:20}).plan,'free');
 assert.throws(()=>accountPlanView({accountId:'b',subscription,nowMs:10}),/owner mismatch/);
 assert.throws(()=>accountPlanView({subscription,nowMs:10}),/owner mismatch/);
});

test('active balance is validated and expired balance is not exposed',()=>{
 const subscription={accountId:'a',sku:'basic',status:'active',startsAtMs:1,expiresAtMs:20,creditsRemaining:750};
 const view=creditsRemaining=>accountPlanView({accountId:'a',subscription:{...subscription,creditsRemaining},nowMs:10});
 assert.equal(view(750).creditsRemaining,750);
 assert.equal(view(0).creditsRemaining,0);
 assert.equal(view(undefined).creditsRemaining,null);
 for(const invalid of [-1,1001,0.5,'750'])assert.throws(()=>view(invalid),/invalid credit balance/);
 assert.equal(accountPlanView({accountId:'a',subscription,nowMs:20}).creditsRemaining,null);
});

test('credit breakdown conserves the paid term allocation',()=>{
 const subscription={accountId:'a',sku:'basic',status:'active',startsAtMs:1,expiresAtMs:20,creditsTotal:1000,creditsUsed:200,creditsReserved:50,creditsRemaining:750};
 const view=overrides=>accountPlanView({accountId:'a',subscription:{...subscription,...overrides},nowMs:10});
 const result=view({});
 assert.equal(result.creditsTotal,1000);
 assert.equal(result.creditsUsed,200);
 assert.equal(result.creditsReserved,50);
 assert.equal(result.creditsRemaining,750);
 for(const overrides of [{creditsRemaining:800},{creditsReserved:-1},{creditsTotal:2500},{creditsUsed:undefined}])assert.throws(()=>view(overrides),/inconsistent credit breakdown/);
 const expired=accountPlanView({accountId:'a',subscription,nowMs:20});
 for(const key of ['creditsTotal','creditsUsed','creditsReserved','creditsRemaining'])assert.equal(expired[key],null);
});

test('scheduled downgrade and cancellation are visible without changing the current plan',()=>{
 const base={accountId:'a',sku:'pro',status:'active',startsAtMs:1,expiresAtMs:100,
  creditsTotal:2500,creditsUsed:100,creditsReserved:50,creditsRemaining:2350};
 const downgrade=accountPlanView({accountId:'a',subscription:{...base,scheduledPlan:'basic',scheduledAtMs:100,scheduledKind:'downgrade'},nowMs:10});
 assert.equal(downgrade.plan,'pro');
 assert.deepEqual([downgrade.scheduledPlan,downgrade.scheduledAtMs,downgrade.scheduledKind],['basic',100,'downgrade']);
 const cancel=accountPlanView({accountId:'a',subscription:{...base,scheduledPlan:'free',scheduledAtMs:100,scheduledKind:'cancel'},nowMs:10});
 assert.equal(cancel.plan,'pro');assert.equal(cancel.cancellationScheduled,true);
});

test('customer catalog projects only allowed public fields',()=>{
 for(const plan of publicPlanCatalog().plans)assert.deepEqual(Object.keys(plan).sort(),['amountIdr','credits','periodDays','priceUsd','quotaBytes','sku']);
});
