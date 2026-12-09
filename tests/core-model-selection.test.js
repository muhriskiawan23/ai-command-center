import test from 'node:test';
import assert from 'node:assert/strict';
import {selectModelCandidate} from '../src/core/model-selection.js';
const req=()=>({capability:'coding',minQuality:80,remainingMicroUsd:100,now:1000,deadlineAt:2000,allowAlternative:true});
const model=(id,patch={})=>({id,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:'coding',quality:90,evidenceExpiresAt:1500,allInCostMicroUsd:20,estimatedLatencyMs:100,...patch});
test('OpenAI-first selects least costly eligible OpenAI candidate',()=>{
 const result=selectModelCandidate([model('expensive',{allInCostMicroUsd:50}),model('economy'),model('external',{provider:'other',alternativeApproved:true,allInCostMicroUsd:1})],req());
 assert.equal(result.modelId,'economy');assert.equal(result.requiresReservation,true);assert.ok(Object.isFrozen(result));
});
test('ineligible candidates never become available merely because catalog lists them',()=>{
 for(const patch of [{entitlementVerified:false},{policyAllowed:false},{available:false},{qualityCapability:'chat'},{quality:79},{evidenceExpiresAt:1000},{allInCostMicroUsd:null},{allInCostMicroUsd:101},{estimatedLatencyMs:1000}])
  assert.equal(selectModelCandidate([model('candidate',patch)],req()).status,'unavailable');
});
test('external fallback needs explicit permission and absence of eligible OpenAI',()=>{
 const other=model('external',{provider:'other',alternativeApproved:true});
 assert.equal(selectModelCandidate([model('openai',{available:false}),other],req()).provider,'other');
 assert.equal(selectModelCandidate([other],{...req(),allowAlternative:false}).status,'unavailable');
 assert.equal(selectModelCandidate([{...other,alternativeApproved:false}],req()).status,'unavailable');
});
test('unknown costs, expired deadline and invalid constraints fail closed',()=>{
 assert.equal(selectModelCandidate([model('x')],{...req(),remainingMicroUsd:0}).status,'unavailable');
 assert.equal(selectModelCandidate([model('x')],{...req(),deadlineAt:1000}).reason,'deadline');
 assert.throws(()=>selectModelCandidate([],{...req(),remainingMicroUsd:-1}),TypeError);
});
test('tie breaks deterministically without mutating source order',()=>{
 const models=[model('z'),model('a')];
 assert.equal(selectModelCandidate(models,req()).modelId,'a');assert.equal(models[0].id,'z');
});
test('measured task score is insufficient without verified modality evidence',()=>{
 const r={...req(),capability:'multimodal_vision'};
 for(const verifiedCapabilities of [undefined,[],['text'],['vision'],['text','vision',null]])
  assert.equal(selectModelCandidate([model('x',{qualityCapability:r.capability,verifiedCapabilities})],r).status,'unavailable');
 assert.equal(selectModelCandidate([model('x',{qualityCapability:r.capability,verifiedCapabilities:['text','vision']})],r).modelId,'x');
});
test('duplicate model identity and unknown semantic profile fail closed',()=>{
 assert.throws(()=>selectModelCandidate([model('x'),model('x',{available:false})],req()),/duplicate_model_candidate/);
 assert.throws(()=>selectModelCandidate([],{...req(),capability:'constructor'}),/Unknown task profile/);
});
test('canonical Workers AI IDs are pinned without admitting other provider namespaces',()=>{
 const id='@cf/meta/llama-3.3-70b-instruct-fp8-fast',provider='cloudflare-workers-ai';
 const candidate=model(id,{provider,alternativeApproved:true});
 assert.equal(selectModelCandidate([candidate],{...req(),requiredModel:{id,provider}}).modelId,id);
 assert.equal(selectModelCandidate([model(id)],req()).status,'unavailable');
 assert.throws(()=>selectModelCandidate([candidate],{...req(),requiredModel:{id:'@cf/meta/../x',provider}}),/invalid_required_model/);
});
