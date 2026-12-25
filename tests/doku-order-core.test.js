import test from 'node:test';
import assert from 'node:assert/strict';
import {createDokuOrderSnapshot,matchesDokuPayment} from '../src/doku-order-core.js';
const input={accountId:'account-test',invoiceId:'invoice-test-0001',sku:'basic',nowMs:1000};
const order=createDokuOrderSnapshot({...input,amountIdr:1,credits:999999});
const paid={invoiceId:order.invoiceId,amountIdr:91771,currency:'IDR',status:'paid'};
test('order ignores untrusted price and credits',()=>{
 assert.equal(order.amountIdr,91771);assert.equal(order.credits,1000);assert.equal(order.periodDays,30);assert.ok(Object.isFrozen(order));
});
test('normalized evidence must match locked order',()=>{
 assert.equal(matchesDokuPayment(order,paid),true);
 for(const change of [{amountIdr:1},{amountIdr:'91771'},{invoiceId:'other'},{currency:'USD'},{status:'failed'},{status:'expired'},{status:'pending'}]) assert.equal(matchesDokuPayment(order,{...paid,...change}),false);
 assert.equal(matchesDokuPayment({...order,status:'paid'},paid),false);
});
test('invalid order inputs rejected',()=>{
 for(const change of [{sku:'free'},{accountId:''},{invoiceId:'bad'},{nowMs:NaN}]) assert.throws(()=>createDokuOrderSnapshot({...input,...change}),TypeError);
});
