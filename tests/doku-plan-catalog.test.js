import test from 'node:test';
import assert from 'node:assert/strict';
import {DOKU_CATALOG_VERSION,DOKU_PLAN_CATALOG,dokuPlan} from '../src/doku-plan-catalog.js';
import {officialPlan} from '../src/official-plan-catalog.js';
test('approved DOKU candidate prices and credits',()=>{
 assert.equal(DOKU_CATALOG_VERSION,'doku-20261225-v1');
 assert.deepEqual(dokuPlan('basic'),{priceUsd:'4.99',amountIdr:91771,credits:1000,periodDays:30,providerBudgetUsd:'1.00'});
 assert.deepEqual(dokuPlan('pro'),{priceUsd:'11.99',amountIdr:220508,credits:2500,periodDays:30,providerBudgetUsd:'2.50'});
});
test('reject unknown products and protect catalog',()=>{
 for(const sku of ['free','guest','topup','__proto__',null]) assert.throws(()=>dokuPlan(sku),TypeError);
 assert.ok(Object.isFrozen(DOKU_PLAN_CATALOG));
 assert.ok(Object.isFrozen(dokuPlan('basic')));
});
test('legacy catalog remains unchanged during migration',()=>{
 assert.equal(officialPlan('basic').priceUsd,'3.99');
 assert.equal(officialPlan('pro').priceUsd,'9.99');
});
