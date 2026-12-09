import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotPlan,quoteSubscription,projectSubscriptionFinance} from '../src/company-finance-projection-offline.js';

const plan={sku:'basic',version:'draft-v1',effectiveAtMs:0,priceMicroUsd:'1990000',credits:'500',maxProviderMicroUsd:'500000',maxCostMicroUsdPerCredit:'1000'};
const quote=quoteSubscription({plan,orderId:'order-1',userId:'user-1',issuedAtMs:100,expiresAtMs:1000,fxMicroIdrPerUsd:'16000000000',fxSource:'fixture'});
const record={quote,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:'order-1',amountIdr:'31840',paidAtMs:200,reference:'ref-1'},term:{startMs:200,endMs:1200}};
const report=(records,asOfMs=700)=>projectSubscriptionFinance({records,asOfMs});

test('locked IDR and prior price version survive price proposal changes',()=>{
  assert.equal(quote.amountIdr,'31840');
  const next=quoteSubscription({...quote,plan:{...plan,priceMicroUsd:'2990000',version:'draft-v2'}});
  assert.equal(next.amountIdr,'47840');
  assert.equal(quote.plan.priceMicroUsd,'1990000');
  assert.equal(report([record]).collectedQuoteMicroUsd,'1990000');
});
test('credit and maximum provider cost must agree',()=>{
  assert.throws(()=>snapshotPlan({...plan,credits:'501'}));
  assert.throws(()=>snapshotPlan({...plan,priceMicroUsd:'500000'}));
});
test('exact replay once; receipt and recognition balance',()=>{
  const p=report([record,record]);
  assert.equal(p.uniqueOrders,1);
  assert.equal(p.collectedQuoteMicroUsd,'1990000');
  assert.equal(p.earnedMicroUsd,'995000');
  assert.equal(p.deferredMicroUsd,'995000');
  assert.equal(p.originalProviderBudgetMicroUsd,'500000');
  assert.deepEqual(p.journals.map(x=>[x.debit,x.credit,x.microUsd]),[
    ['payment_clearing','deferred_subscription_revenue','1990000'],
    ['deferred_subscription_revenue','subscription_revenue','995000']
  ]);
  assert.equal(report([record],199).collectedQuoteMicroUsd,'0');
  assert.equal(report([record],1200).deferredMicroUsd,'0');
});
test('wrong amount, missing settlement, untrusted source and expired quote reject',()=>{
  for(const patch of [{amountIdr:'1'},{status:'pending'},{source:'browser'},{paidAtMs:1000},{currency:'USD'}]){
    assert.throws(()=>report([{...record,payment:{...record.payment,...patch}}]));
  }
});
test('conflicting replay and cross-order duplicate merchant reference reject',()=>{
  assert.throws(()=>report([record,{...record,term:{startMs:200,endMs:1300}}]));
  assert.throws(()=>report([record,{...record,quote:{...quote,orderId:'order-2'},payment:{...record.payment,orderId:'order-2'}}]));
});
test('invalid windows and altered quote totals reject',()=>{
  assert.throws(()=>quoteSubscription({...quote,expiresAtMs:100}));
  assert.throws(()=>report([{...record,quote:{...quote,amountIdr:'1'}}]));
  assert.throws(()=>report([{...record,term:{startMs:199,endMs:1200}}]));
});
