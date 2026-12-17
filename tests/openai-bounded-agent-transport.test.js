import test from 'node:test';
import assert from 'node:assert/strict';
import {createBoundedAgentTransport} from '../src/core/openai-bounded-agent-transport.js';
const env=()=>({BOR_OPENAI_AGENTS_API_KEY:'fixture-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:'fixture-model',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true'});
const input={input:'Analyze this fixture.',operationKey:'task-budget:'+'a'.repeat(64),pricingDigest:'b'.repeat(64),proposalDigest:'d'.repeat(64),receiptRef:'external:'+'e'.repeat(64),inputBound:100,outputBound:64,deadlineAt:5000};
const json=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
function fixture(overrides={}){
 const e=env(),calls=[],claims=[];
 const adapter=createBoundedAgentTransport(e,{clock:()=>1000,authorizeCount:async()=>true,claimDispatch:async x=>{claims.push(x);return true},fetchImpl:async(url,init)=>{
  const b=JSON.parse(init.body);calls.push({url,body:b,init});
  if(url.endsWith('/input_tokens'))return json({object:'response.input_tokens',input_tokens:12});
  return json({object:'response',id:'resp_fixture',status:'completed',model:b.model,service_tier:'default',metadata:b.metadata});
 },...overrides});
 return {e,adapter,calls,claims};
}
test('bounded agent counts exact input before one authorized generation',async()=>{
 const f=fixture(),r=await f.adapter.start(input);
 assert.equal(r.responseId,'resp_fixture');assert.equal(f.calls.length,2);assert.equal(f.claims.length,1);
 assert.equal(f.claims[0].inputTokens,12);assert.equal(f.claims[0].requestDigest,r.requestDigest);
 assert.deepEqual(f.calls[0].body.input,f.calls[1].body.input);
 assert.deepEqual(f.calls[1].body.tools,[]);assert.equal(f.calls[1].body.max_output_tokens,64);
 assert.equal(f.calls[1].init.redirect,'error');
 assert.equal(f.calls[1].init.headers['OpenAI-Project'],'proj_fixture');
});
test('missing count authorization or disabled configuration performs no provider work',async()=>{
 const f=fixture({authorizeCount:async()=>false});await assert.rejects(f.adapter.start(input));assert.equal(f.calls.length,0);
 const g=fixture();g.e.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED='false';await assert.rejects(g.adapter.start(input));assert.equal(g.calls.length,0);
});
test('over-bound count prevents dispatch and generation',async()=>{
 let calls=0,claims=0;const f=fixture({fetchImpl:async()=>{calls++;return json({object:'response.input_tokens',input_tokens:101})},claimDispatch:async()=>{claims++;return true}});
 await assert.rejects(f.adapter.start(input));assert.equal(calls,1);assert.equal(claims,0);
});
test('denied durable claim prevents generation',async()=>{
 const f=fixture({claimDispatch:async()=>false});await assert.rejects(f.adapter.start(input));assert.equal(f.calls.length,1);
});
test('ambiguous generation never retries and returns no success receipt',async()=>{
 let calls=0;const f=fixture({fetchImpl:async()=>{calls++;if(calls===1)return json({object:'response.input_tokens',input_tokens:1});throw Error('timeout')}});
 await assert.rejects(f.adapter.start(input));assert.equal(calls,2);assert.equal(f.claims.length,1);
});
test('foreign correlation or model cannot be accepted',async()=>{
 let calls=0;const f=fixture({fetchImpl:async()=>++calls===1?json({object:'response.input_tokens',input_tokens:1}):json({object:'response',id:'resp_fixture',status:'completed',model:'foreign',service_tier:'default',metadata:{bor_dispatch_correlation:'c'.repeat(64)}})});
 await assert.rejects(f.adapter.start(input));assert.equal(calls,2);
});

test('pinned read checks ownership twice and returns measured usage only',async()=>{
 let reads=0,calls=0;
 const f=fixture({authorizeRead:async()=>{reads++;return true},fetchImpl:async(url,init)=>{
  calls++;
  if(init.method==='GET')return json({object:'response',id:'resp_fixture',status:'completed',model:'fixture-model',service_tier:'default',metadata:{bor_dispatch_correlation:correlation},tools:[],output:[{type:'message'}],usage:{input_tokens:12,output_tokens:9,total_tokens:21}});
  if(url.endsWith('/input_tokens'))return json({object:'response.input_tokens',input_tokens:12});
  const body=JSON.parse(init.body);return json({object:'response',id:'resp_fixture',status:'completed',model:body.model,service_tier:'default',metadata:body.metadata});
 }});
 const start=await f.adapter.start(input),correlation=start.correlation;
 const pin={...input,...start};
 const result=await f.adapter.inspect(pin);
 assert.deepEqual(result.usage,{inputTokens:12,outputTokens:9,totalTokens:21});
 assert.equal(result.settlementAuthorized,false);assert.equal(reads,2);assert.equal(calls,3);
 await assert.rejects(f.adapter.inspect({...pin,operationKey:'task-budget:'+'c'.repeat(64)}));assert.equal(calls,3);
});
test('unowned response ID and absent read hook cannot reach provider',async()=>{
 const f=fixture();const start=await f.adapter.start(input);
 await assert.rejects(f.adapter.inspect({...input,...start}));assert.equal(f.calls.length,2);
});
