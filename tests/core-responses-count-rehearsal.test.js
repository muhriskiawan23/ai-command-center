import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSyntheticResponsesSender} from '../evaluation/core-responses-send-rehearsal.js';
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

const acceptance={object:'response',id:'resp_fixture',model:modelId,service_tier:'default',status:'completed',metadata:body.metadata};
const sendQuery=(b=body)=>({...query(b),correlation:b.metadata.bor_dispatch_correlation});
test('sender submits exact counted serialization and projects acceptance only',async()=>{
 let calls=0;const q=sendQuery();
 const send=createSyntheticResponsesSender({rehearsal:true,projectRef,modelId,fetchImpl:async(url,init)=>{
  calls++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  assert.equal(init.headers['OpenAI-Project'],projectRef);assert.equal(init.headers.Authorization,undefined);
  assert.equal(init.body,q.serialized);
  return Response.json({...acceptance,output:[{text:'private fixture'}],usage:{input_tokens:6,output_tokens:1,total_tokens:7}});
 }});
 assert.deepEqual(await send(q),acceptance);assert.equal(calls,1);
});
test('sender rejects altered request or correlation before calling transport',async()=>{
 let calls=0;const send=createSyntheticResponsesSender({rehearsal:true,projectRef,modelId,fetchImpl:async()=>{calls++;throw Error('unexpected')}});
 for(const q of [{...sendQuery(),correlation:'f'.repeat(64)},{...sendQuery(),requestDigest:'f'.repeat(64)},{...sendQuery(),projectRef:'proj_other'},sendQuery({...body,tools:[{type:'web_search'}]}),sendQuery({...body,service_tier:'priority'})])await assert.rejects(send(q));
 assert.equal(calls,0);
});
test('sender rejects ambiguous, mismatched and oversized provider responses without retry',async()=>{
 for(const factory of [()=>new Response('provider secret',{status:503}),()=>Response.json({...acceptance,id:'sess_wrong'}),()=>Response.json({...acceptance,model:'other'}),()=>Response.json({...acceptance,service_tier:'priority'}),()=>Response.json({...acceptance,status:'unknown'}),()=>Response.json({...acceptance,metadata:{bor_dispatch_correlation:'f'.repeat(64)}}),()=>Response.json({...acceptance,padding:'x'.repeat(131073)}),()=>{throw Error('timeout');}]){
  let calls=0;const send=createSyntheticResponsesSender({rehearsal:true,projectRef,modelId,fetchImpl:async()=>{calls++;return factory();}});
  await assert.rejects(send(sendQuery()),/bounded_responses_transport_unconfirmed/);assert.equal(calls,1);
 }
});
