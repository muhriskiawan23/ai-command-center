import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const binding={scope,stepId:'s1',runId:'run1',operationKey:'task-budget:'+'a'.repeat(64),bindingDigest:'b'.repeat(64),pricingDigest:'c'.repeat(64),modelId:'fixture-luna'};
const projectRef='proj_fixture';
const row={...scope,stepId:binding.stepId,runId:binding.runId,operationKey:binding.operationKey,bindingDigest:binding.bindingDigest,pricingDigest:binding.pricingDigest,modelId:binding.modelId,provider:'openai',projectRef,responseId:'resp_fixture',correlation:'d'.repeat(64),inputBound:10,outputBound:10};
const fresh=()=>({object:'response',id:row.responseId,model:row.modelId,status:'cancelled',metadata:{bor_dispatch_correlation:row.correlation},usage:{input_tokens:2,output_tokens:1,total_tokens:3},output:[{content:'private fixture'}]});
const observed={status:'terminal_usage_observed',providerStatus:'cancelled',usage:{inputTokens:2,outputTokens:1,totalTokens:3},authorization:'not_granted'};
const unavailable={status:'evidence_unavailable',authorization:'not_granted'};
async function inspect(response,mutate=()=>{},replace=row){let reads=0,calls=0;const service=createOpenAIResponseEvidence({projectRef,readResponse:async()=>{calls++;return response;},readDispatchReceipt:async()=>{if(++reads===2){mutate(response);return replace;}return row;}});const result=await service.inspect(binding);assert.equal(reads,2);assert.equal(calls,1);return result;}
test('valid cancelled response remains read-only',async()=>{const r=await inspect(fresh());assert.deepEqual(r,observed);assert.ok(Object.isFrozen(r.usage));});
test('initial unknown usage cannot be promoted during second receipt read',async()=>{const r=fresh();r.usage=null;assert.deepEqual(await inspect(r,x=>{x.usage={input_tokens:2,output_tokens:1,total_tokens:3};}),{status:'terminal_usage_unverified',providerStatus:'cancelled',authorization:'not_granted'});});
test('initial active response cannot become terminal during second receipt read',async()=>{const r=fresh();r.status='in_progress';assert.deepEqual(await inspect(r,x=>{x.status='cancelled';}),{status:'provider_active',providerStatus:'in_progress',authorization:'not_granted'});});
test('mismatched response correlation cannot be repaired during second receipt read',async()=>{const r=fresh();r.metadata.bor_dispatch_correlation='e'.repeat(64);assert.deepEqual(await inspect(r,x=>{x.metadata.bor_dispatch_correlation=row.correlation;}),unavailable);});
test('usage mutation cannot replace originally observed counts',async()=>{assert.deepEqual(await inspect(fresh(),x=>{x.usage.input_tokens=9;x.usage.total_tokens=10;}),observed);});
test('changed dispatch receipt still invalidates pinned response',async()=>{assert.deepEqual(await inspect(fresh(),()=>{}, {...row,inputBound:9}),unavailable);});

const exactDispatch = {projectRef, responseId:row.responseId, correlation:row.correlation,inputBound:row.inputBound,outputBound:row.outputBound};
for (const [field,value] of [['projectRef','other-project'],['responseId','resp_other'],['correlation','e'.repeat(64)],['inputBound',9],['outputBound',9],['inputBound',0]]) {
  test('pinned dispatch mismatch blocks provider read: '+field+'='+value,async()=>{
    let calls=0;
    const service=createOpenAIResponseEvidence({projectRef,readDispatchReceipt:async()=>row,readResponse:async()=>{calls++;return fresh();}});
    assert.deepEqual(await service.inspect({...binding,expectedDispatch:{...exactDispatch,[field]:value}}),unavailable);
    assert.equal(calls,0);
  });
}
test('exact pinned dispatch works and is copied before async read',async()=>{
  const expectedDispatch={...exactDispatch};
  const service=createOpenAIResponseEvidence({projectRef,readDispatchReceipt:async()=>{expectedDispatch.responseId='resp_changed';return row;},readResponse:async()=>fresh()});
  assert.deepEqual(await service.inspect({...binding,expectedDispatch}),observed);
});
