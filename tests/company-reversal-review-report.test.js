import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteOfficialSubscription} from '../src/company-finance-projection-offline.js';
import {projectReversalReview,readReversalTransactions} from '../src/company-reversal-review-report.js';
import {dispatchCompanyFinance} from '../src/company-finance-dispatch.js';
const at=1796817257245,start=at+1000,day=86400000;
const q=quoteOfficialSubscription({sku:'basic',orderId:'INV1',userId:'111111',issuedAtMs:at,expiresAtMs:at+900000});
const record={quote:q,payment:{source:'synthetic_merchant_fixture',status:'settled',currency:'IDR',orderId:'INV1',amountIdr:'73381',paidAtMs:start,reference:'PAY1'},term:{startMs:start,endMs:start+30*day}};
const reversal={order_id:'INV1',user_id:'111111',original_ref:'PAY1',reversal_ref:'REV1',kind:'refund',amount_idr:73381,observed_ms:start+15*day,source:'synthetic_reversal_fixture'};
const reg={order_id:'INV1',user_id:'111111',reversal_ref:'REV1',effective_ms:reversal.observed_ms,gross_micro_usd:3990000,earned_micro_usd:1995000,deferred_micro_usd:1995000};
const input={records:[record],reversals:[reversal],registered:[reg],expenses:[{bucket:'basic',total:'500000'}],asOfMs:start+20*day};
test('gross and adjusted revenue remain separate; costs remain; no cash',()=>{
 const p=projectReversalReview(input);assert.equal(p.grossReceiptsMicroUsd,'3990000');assert.equal(p.reversedGrossMicroUsd,'3990000');assert.equal(p.adjustedRevenueMicroUsd,'0');assert.equal(p.adjustedDeferredMicroUsd,'0');assert.equal(p.adjustedContributionMicroUsd,'-500000');assert.equal(p.retainedProposalCount,1);assert.equal(p.cashFlowMicroUsd,null);assert.equal(p.postingAuthorized,false);
 assert.equal(projectReversalReview({...input,registered:[]}).pendingProposalCount,1);
 assert.throws(()=>projectReversalReview({...input,registered:[{...reg,earned_micro_usd:1}]}));
 assert.throws(()=>projectReversalReview({...input,reversals:[reversal,reversal]}));
});
test('reversal transaction remains review; wrong owner fails',async()=>{
 const db={prepare(){return{bind(){return{all:async()=>({results:[{record_json:JSON.stringify(record),reversal_kind:'refund',reversal_ms:reversal.observed_ms}]})}}}}};
 assert.equal((await readReversalTransactions(db,'111111',input.asOfMs))[0].status,'reversal_review');
 await assert.rejects(()=>readReversalTransactions(db,'222222',input.asOfMs));
});
test('mismatched review flags block old finance routes',async()=>{
 const r=await dispatchCompanyFinance(new Request('https://example.test/admin/finance'),{BOR_COMPANY_FINANCE_RUNTIME_MODE:'isolated_synthetic_v1',BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED:'true'});
 assert.equal(r.status,503);
});