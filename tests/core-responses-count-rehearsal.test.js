import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSyntheticResponsesCountReader} from '../evaluation/core-responses-count-rehearsal.js';
const projectRef='proj_fixture',modelId='fixture-luna';
const body={model:modelId,input:[{role:'user',content:[{type:'input_text',text:'fixture request'}]}],tools:[],max_output_tokens:4,service_tier:'default',truncation:'disabled',store:true,stream:false,metadata:{bor_dispatch_correlation:'a'.repeat(64)}};
function query(b=body){const serialized=JSON.stringify(b);return {projectRef,modelId,serialized,requestDigest:createHash('sha256').update(serialized).digest('hex')}}
test('count reader sends only same model, input and token-affecting parameters, and binds original generation digest',async()=>{
 let calls=0;
 const reader=createSyntheticResponsesCountReader({rehearsal:true,projectRef,modelId,fetchImpl:async(url,init)=>{
  calls++;assert.equal(url,'https://api.openai.com/v1/responses/input_tokens');assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  assert.equal(init.headers['OpenAI-Project'],projectRef);assert.equal(init.headers.Authorization,undefined);
  assert.deepEqual(JSON.parse(init.body),{model:modelId,input:body.input,tools:[],truncation:'disabled'});
  return Response.json({object:'response.input_tokens',input_tokens:6});
 }});
 const q=query();assert.deepEqual(await reader(q),{verified:true,requestDigest:q.requestDigest,modelId,inputTokens:6});assert.equal(calls,1);
});
test('count reader rejects substituted digest, foreign project and unapproved request shapes before fetch',async()=>{
 let calls=0;const reader=createSyntheticResponsesCountReader({rehearsal:true,projectRef,modelId,fetchImpl:async()=>{calls++;throw Error('unexpected')}});
 for(const q of [{...query(),requestDigest:'f'.repeat(64)},{...query(),projectRef:'proj_other'},query({...body,tools:[{type:'web_search'}]}),query({...body,service_tier:'priority'}),query({...body,previous_response_id:'resp_fixture'}),query({...body,model:'other-model'})])
  await assert.rejects(reader(q),/bounded_responses_count_unverified/);
 assert.equal(calls,0);
});
test('count reader rejects ambiguous HTTP, malformed, oversized and invalid count responses without retry',async()=>{
 for(const factory of [()=>new Response('secret',{status:503}),()=>new Response('not json',{headers:{'content-type':'application/json'}}),()=>Response.json({object:'wrong',input_tokens:6}),()=>Response.json({object:'response.input_tokens',input_tokens:0}),()=>Response.json({object:'response.input_tokens',input_tokens:1.5}),()=>Response.json({object:'response.input_tokens',input_tokens:6,padding:'x'.repeat(5000)})]){
  let calls=0;const reader=createSyntheticResponsesCountReader({rehearsal:true,projectRef,modelId,fetchImpl:async()=>{calls++;return factory();}});
  await assert.rejects(reader(query()),/bounded_responses_count_unverified/);assert.equal(calls,1);
 }
});
