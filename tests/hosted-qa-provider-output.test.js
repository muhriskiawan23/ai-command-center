import test from 'node:test';
import assert from 'node:assert/strict';
import {extractWorkersTextArtifact,createTextProtocolFixtureAdapter} from '../tools/recovery/core-provider-protocol-offline.mjs';
const model='@cf/openai/gpt-oss-20b';
const usage={prompt_tokens:89,completion_tokens:58,total_tokens:147};
const chat=(message={},choice={})=>({model,usage,choices:[{finish_reason:'stop',message:{role:'assistant',content:'QA_OK',...message},...choice}]});
test('extracts legacy and documented Chat Completions assistant content',()=>{
 assert.deepEqual(extractWorkersTextArtifact({response:'QA_OK',usage},model),{kind:'fixture',content:'QA_OK'});
 assert.deepEqual(extractWorkersTextArtifact(chat({reasoning_content:'not a public artifact'}),model),{kind:'fixture',content:'QA_OK'});
});
test('does not publish reasoning-only, tool, refusal, incomplete or ambiguous outputs',()=>{
 for(const r of [chat({content:null,reasoning_content:'private reasoning'}),chat({content:''}),chat({tool_calls:[{}]}),chat({function_call:{}}),chat({refusal:'denied'}),chat({role:'tool'}),chat({}, {finish_reason:'length'}),chat({}, {finish_reason:'tool_calls'}),{...chat(),choices:[...chat().choices,...chat().choices]},{...chat(),model:'wrong'},{...chat(),response:'different'},{response:'QA_OK',tool_calls:[{}]},chat({content:'x'.repeat(4096)})]){
  assert.equal(extractWorkersTextArtifact(r,model),null);
 }
});
test('adapter preserves measured usage independent of output and never retries',async()=>{
 let calls=0;
 const tariff={modelId:model,maxInputTokens:128000,maxOutputTokens:128,maxToolCredits:0};
 const make=r=>createTextProtocolFixtureAdapter({key:'fixture',action:'chat.text',provider:'cloudflare-workers-ai',tariff,prompt:'QA',tokenUpperBound:()=>100,transport:async()=>{calls++;return r}});
 for(const r of [chat(),chat({content:null,reasoning_content:'private'})]){
  const result=await make(r).invoke({bounds:tariff,inputs:[]});
  assert.equal(result.receipt,r);assert.deepEqual(result.receipt.usage,usage);
  assert.equal(!!result.artifact,r.choices[0].message.content!==null);
 }
 assert.equal(calls,2);
});
