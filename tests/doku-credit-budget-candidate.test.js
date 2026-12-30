import test from 'node:test';
import assert from 'node:assert/strict';
import {dokuCatalogCreditBudget,quoteDokuTextBudget} from '../src/doku-credit-budget-candidate.js';
const rates={inputRateMicroUsdPerMillion:293000n,outputRateMicroUsdPerMillion:2253000n};
const quote=(sku,inputTokens,outputTokens)=>quoteDokuTextBudget({sku,inputTokens,outputTokens,...rates});
test('both catalog plans allocate exactly 1000 micro-USD in provider budget per credit',()=>{
 assert.deepEqual(dokuCatalogCreditBudget('basic'),{providerBudgetMicroUsd:1000000n,budgetPerCreditMicroUsd:1000n,credits:1000});
 assert.deepEqual(dokuCatalogCreditBudget('pro'),{providerBudgetMicroUsd:2500000n,budgetPerCreditMicroUsd:1000n,credits:2500});
 assert.throws(()=>dokuCatalogCreditBudget('free'));
});
test('candidate quotes round up to whole credits; the same usage costs the same on each tier',()=>{
 assert.deepEqual(quote('basic',1000,300),{costMicroUsd:969n,budgetPerCreditMicroUsd:1000n,candidateCredits:1,withinFullPlan:true});
 assert.equal(quote('basic',4000,1500).candidateCredits,5);
 assert.equal(quote('pro',4000,1500).candidateCredits,5);
 assert.equal(quote('pro',8000,2500).candidateCredits,8);
});
test('larger context and output cannot cost fewer credits and excessive quotes do not fit the plan',()=>{
 const q=quote('basic',4000,1500);
 assert.ok(quote('basic',5000,1500).candidateCredits>=q.candidateCredits);
 assert.ok(quote('basic',4000,2000).candidateCredits>=q.candidateCredits);
 assert.equal(quote('basic',1000000,1000000).withinFullPlan,false);
});
test('missing, zero, fractional or unsafe inputs and rates fail closed',()=>{
 for(const bad of [{inputRateMicroUsdPerMillion:null},{outputRateMicroUsdPerMillion:0n},{inputRateMicroUsdPerMillion:0.293},{inputTokens:0},{inputTokens:1.5},{outputTokens:-1},{outputTokens:Number.MAX_SAFE_INTEGER+1}]){
  assert.throws(()=>quoteDokuTextBudget({sku:'basic',inputTokens:1000,outputTokens:300,...rates,...bad}));
 }
});
