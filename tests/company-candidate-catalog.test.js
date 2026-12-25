import {DOKU_PLAN_CATALOG} from '../src/doku-plan-catalog.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BOR_PLAN_PRICES,BOR_CANDIDATE_PLAN_PRICES,previewBillingQuote,previewCandidateSubscriptionQuote} from '../src/billing-quote-core.js';
import {renderFinance} from '../src/company-finance-admin-offline.js';
const input={fxIdrPerUsd:'16000',fxSource:'fixture',issuedAtMs:0,expiresAtMs:900000,gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000};
test('candidate quotes lock server catalog and preserve legacy preview',()=>{
 for(const [sku,price,credits,gross,budget,base] of [['basic','3.99','500','63840','16000','0.50'],['pro','9.99','2000','159840','64000','2.00']]){
  const q=previewCandidateSubscriptionQuote({...input,sku,proposedCredits:1,proposedTariffVersion:'forged',providerBudgetUsd:'0'});
  assert.equal(q.priceUsd,price);assert.equal(q.proposedCredits,credits);assert.equal(q.lockedIdrPreview,gross);assert.equal(q.providerBudgetIdr,budget);assert.equal(q.baseProviderBudgetUsd,base);assert.equal(q.proposedTariffVersion,'candidate-20261209-v1');assert.equal(q.periodDays,30);assert.equal(q.creditPolicy,'flexible_term_pool');assert.equal(q.checkoutEnabled,false);assert.equal(q.realCreditsGranted,false);assert.equal(q.launchEligible,false);assert.equal(q.passesMarginScreen,true);
 }
 assert.equal(BOR_PLAN_PRICES.basic.priceUsd,'1.99');assert.equal(BOR_PLAN_PRICES.pro.priceUsd,'6.99');
 assert.equal(previewBillingQuote({...input,sku:'basic',providerBudgetUsd:'0.50',proposedCredits:500,proposedTariffVersion:'legacy'}).priceUsd,'1.99');
 for(const sku of ['topup','constructor','toString','__proto__'])assert.throws(()=>previewCandidateSubscriptionQuote({...input,sku}));
 assert.throws(()=>previewCandidateSubscriptionQuote({...input,sku:'basic',topupPriceUsd:'0.01'}));
 assert.equal(previewCandidateSubscriptionQuote({...input,sku:'basic',gatewayFeeIdr:999999}).passesMarginScreen,false);
 assert.ok(Object.isFrozen(BOR_CANDIDATE_PLAN_PRICES.basic));
});
test('admin candidate prices come from the candidate catalog',()=>{
 const html=renderFinance({mode:'synthetic_projection_only',freeMicroUsd:'0',basicMicroUsd:'0',proMicroUsd:'0',collectedMicroUsd:'0',earnedMicroUsd:'0',deferredMicroUsd:'0'});
 assert.ok(html.includes('basic.priceUsd+' / 30 hari'));
 assert.ok(html.includes('$'+BOR_CANDIDATE_PLAN_PRICES.pro.priceUsd+' / 30 hari'));
 assert.ok(!html.includes('$1.99 / 30 hari'));
});
+DOKU_PLAN_CATALOG.basic.priceUsd+' / 30 hari'));
 assert.ok(html.includes('pro.priceUsd+' / 30 hari'));
 assert.ok(!html.includes('$1.99 / 30 hari'));
});
+DOKU_PLAN_CATALOG.pro.priceUsd+' / 30 hari'));
 assert.ok(!html.includes('$1.99 / 30 hari'));
});
