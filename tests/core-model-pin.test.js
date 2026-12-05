import test from 'node:test';
import assert from 'node:assert/strict';
import {selectModelCandidate} from '../src/core/model-selection.js';
const req={capability:'coding',minQuality:80,remainingMicroUsd:100,now:1000,deadlineAt:2000,allowAlternative:true};
const model=(id,patch={})=>({id,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:'coding',quality:90,evidenceExpiresAt:1500,allInCostMicroUsd:20,estimatedLatencyMs:100,...patch});
const pin={provider:'openai',id:'fixture-sol'};
const select=(models,extra={})=>selectModelCandidate(models,{...req,requiredModel:pin,...extra});
test('exact server pin outranks cheaper eligible models',()=>assert.equal(select([model('fixture-luna',{allInCostMicroUsd:1}),model('fixture-sol')]).modelId,'fixture-sol'));
test('same model name from another provider is not the pinned identity',()=>assert.equal(select([model('fixture-sol',{provider:'other',alternativeApproved:true})]).status,'unavailable'));
test('unavailable pin never falls back to another model',()=>assert.equal(select([model('fixture-sol',{available:false}),model('fixture-luna')]).status,'unavailable'));
for(const patch of [{entitlementVerified:false},{policyAllowed:false},{allInCostMicroUsd:101},{quality:79},{evidenceExpiresAt:1000},{verifiedCapabilities:[]},{estimatedLatencyMs:1000}]){
 test('pin cannot override eligibility: '+Object.keys(patch)[0],()=>assert.equal(select([model('fixture-sol',patch)]).status,'unavailable'));
}
test('non-OpenAI pin cannot override fallback policy',()=>assert.equal(select([model('fixture-sol',{provider:'other',alternativeApproved:true})],{requiredModel:{provider:'other',id:'fixture-sol'},allowAlternative:false}).status,'unavailable'));
test('invalid pins fail closed',()=>{for(const requiredModel of [null,[],{},'fixture-sol',{provider:'openai',id:''}])assert.throws(()=>select([],{requiredModel}),/invalid_required_model/);});
test('without pin default ranking stays OpenAI-first',()=>assert.equal(select([model('fixture-luna',{allInCostMicroUsd:1}),model('fixture-sol')],{requiredModel:undefined}).modelId,'fixture-luna'));
