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
