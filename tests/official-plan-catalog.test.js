import test from 'node:test';
import assert from 'node:assert/strict';
import {BOR_OFFICIAL_CATALOG_VERSION,BOR_OFFICIAL_EFFECTIVE_AT_MS,BOR_OFFICIAL_PLAN_PRICES,officialPlan} from '../src/official-plan-catalog.js';
import {previewOfficialSubscriptionQuote} from '../src/billing-quote-core.js';
import {quoteOfficialSubscription,quoteSubscription,projectSubscriptionFinance} from '../src/company-finance-projection-offline.js';
const at=BOR_OFFICIAL_EFFECTIVE_AT_MS;
const input={fxIdrPerUsd:'20000',fxSource:'synthetic-cost-fx',issuedAtMs:at,expiresAtMs:at+900000,gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000};
test('official previews keep fixed catalog IDR while costing provider at current assumed FX',()=>{
 for(const [sku,usd,idr,credits,budget] of [['basic','3.99','73381','500','20000'],['pro','9.99','183727','2000','80000']]){
  const q=previewOfficialSubscriptionQuote({...input,sku,proposedCredits:1,providerBudgetUsd:'0',proposedTariffVersion:'forged',fixedGrossIdr:1});
  assert.equal(q.priceUsd,usd);assert.equal(q.lockedIdrPreview,idr);assert.equal(q.proposedCredits,credits);assert.equal(q.providerBudgetIdr,budget);assert.equal(q.catalogVersion,BOR_OFFICIAL_CATALOG_VERSION);assert.equal(q.periodDays,30);assert.equal(q.checkoutEnabled,false);assert.equal(q.realCreditsGranted,false);assert.equal(q.launchEligible,false);assert.equal(q.commercialActivation,false);
  assert.equal(previewOfficialSubscriptionQuote({...input,sku,gatewayFeeIdr:999999}).passesMarginScreen,false);
 }
 for(const sku of ['topup','constructor','__proto__'])assert.throws(()=>officialPlan(sku));
 assert.throws(()=>previewOfficialSubscriptionQuote({...input,sku:'basic',topupPriceUsd:'0.01'}));
 assert.ok(Object.isFrozen(BOR_OFFICIAL_PLAN_PRICES.basic));
});
test('official order quotes pin version, amount, credits and exact 30-day service term',()=>{
 const q=quoteOfficialSubscription({sku:'basic',orderId:'o1',userId:'u1',issuedAtMs:at,expiresAtMs:at+900000,fxMicroIdrPerUsd:'1',plan:{priceMicroUsd:'1'}});
 assert.equal(q.amountIdr,'73381');assert.equal(q.plan.priceMicroUsd,'3990000');assert.equal(q.plan.credits,'500');
 assert.equal(quoteOfficialSubscription({sku:'pro',orderId:'o2',userId:'u1',issuedAtMs:at,expiresAtMs:at+900000}).amountIdr,'183727');
 assert.throws(()=>quoteSubscription({...q,fxMicroIdrPerUsd:'20000000000'}));
 assert.throws(()=>quoteSubscription({...q,plan:{...q.plan,priceMicroUsd:'4990000'}}));
 assert.throws(()=>quoteOfficialSubscription({sku:'basic',orderId:'o3',userId:'u1',issuedAtMs:at-1,expiresAtMs:at+1000}));
 const start=at+1, end=start+30*86400000;
 const record={quote:q,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:'o1',amountIdr:'73381',paidAtMs:start,reference:'r1'},term:{startMs:start,endMs:end}};
 const report=projectSubscriptionFinance({records:[record,record],asOfMs:end});
 assert.equal(report.uniqueOrders,1);assert.equal(report.collectedQuoteMicroUsd,'3990000');assert.equal(report.deferredMicroUsd,'0');
 assert.throws(()=>projectSubscriptionFinance({records:[{...record,term:{startMs:start,endMs:end-1}}],asOfMs:end}));
 assert.throws(()=>projectSubscriptionFinance({records:[{...record,payment:{...record.payment,amountIdr:'36622'}}],asOfMs:end}));
});
