import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewCompanyTopup} from '../src/company-topup-preview.js';
const inputs={fxIdrPerUsd:'16000',fxSource:'test',issuedAtMs:100,expiresAtMs:200,gatewayMethod:'fixture',gatewayFeeIdr:500,gatewayFeeSource:'fixture',gatewayFeeTaxIdr:0,fxReserveIdr:1000,refundReserveIdr:1000,otherVariableCostsIdr:1000,minimumContributionBps:1000};
test('top-up draft derives stress cost from credits rather than caller amount',()=>{
 const pack={version:'draft-v1',credits:500,priceUsd:'1.99'};
 const q=previewCompanyTopup({pack,quoteInputs:{...inputs,providerBudgetUsd:'0',proposedCredits:1,sku:'basic'}});
 assert.equal(q.proposedCredits,'500');
 assert.equal(q.providerStressBudgetUsd,'1.000000');
 assert.equal(q.providerBudgetIdr,'16000');
 assert.equal(q.checkoutEnabled,false);assert.equal(q.realCreditsGranted,false);
 assert.equal(q.passesMarginScreen,true);
 assert.equal(previewCompanyTopup({pack:{...pack,priceUsd:'0.99'},quoteInputs:inputs}).passesMarginScreen,false);
 assert.throws(()=>previewCompanyTopup({pack:{...pack,credits:0},quoteInputs:inputs}));
});
