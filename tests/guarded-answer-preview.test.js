import test from "node:test";
import assert from "node:assert/strict";
import {createGuardedDraft} from "../src/guarded-answer-preview.js";
import {withTextProviderFailover} from "../src/text-provider-failover.js";
import {DEFAULT_MODEL_ID} from "../src/model-gateway.js";
const prefix=Array.from({length:180},(_,i)=>"ordinary"+i+" ").join("");
const frame=x=>"data: "+(typeof x==="string"?x:JSON.stringify(x))+"\n\n";
const chunk=(delta,finish_reason=null)=>({id:"synthetic",model:"gpt-6-luna",object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]});
function fixture(parts){
 return new Response(new ReadableStream({start(c){for(const p of parts)c.enqueue(new TextEncoder().encode(frame(p)));c.close();}}),{headers:{"Content-Type":"text/event-stream"}});
}
test("guarded draft holds trailing content and resets if a split protected value appears",()=>{
 const secret="synthetic-secret-value-that-must-not-appear";
 const events=[],draft=createGuardedDraft({TEST_SECRET:secret},[],e=>events.push(e));
 draft.push(prefix);
 assert.ok(events.some(e=>e.type==="draft_delta"));
 draft.push(secret.slice(0,20));draft.push(secret.slice(20)+prefix);
 assert.equal(draft.finish(prefix+secret+prefix),false);
 assert.equal(events.at(-1).type,"draft_reset");
 assert.ok(!events.map(e=>e.text||"").join("").includes(secret));
});
test("guarded draft checks copied system fragments and never streams trailing unverified text",()=>{
 const system=Array.from({length:20},(_,i)=>"privateinstruction"+i).join(" ");
 const events=[],draft=createGuardedDraft({},[system],e=>events.push(e));
 draft.push(prefix);draft.push(system.slice(0,100));draft.push(system.slice(100)+prefix);
 assert.equal(draft.finish(prefix+system+prefix),false);
 assert.equal(events.at(-1).type,"draft_reset");
 assert.ok(!events.map(e=>e.text||"").join("").includes(system));
});
function env(flags, fallback){
 return {...flags,BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"synthetic-key-not-for-output",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1",DB:{prepare:()=>({bind:()=>({first:async()=>({units:100})})})},AI:{run:fallback}};
}
test("long output requires both server flags and server preview options; fallback cap remains 2200",async()=>{
 for(const enabled of [false,true]){
  let calls=0,fallback=0;const events=[];
  const e=withTextProviderFailover(env({BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:String(enabled)},async(_m,p)=>{fallback++;assert.equal(p.max_tokens,2200);return {response:"fallback"};}),async(_url,req)=>{
   calls++;const body=JSON.parse(req.body);assert.equal(body.max_completion_tokens,16384);assert.equal(body.stream,true);
   // Missing DONE must reset the already delivered draft, never repeat it.
   return fixture([chunk({content:prefix})]);
  });
  const result=await e.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"fixture"}],max_tokens:16384},{lunaLongOutput:true,onDraft:e=>events.push(e)});
  assert.equal(calls,enabled?1:0);assert.equal(fallback,1);assert.equal(result.response,"fallback");
  if(enabled){assert.equal(events[0].type,"draft_delta");assert.equal(events.at(-1).type,"draft_reset");}
  else assert.deepEqual(events,[]);
 }
});
test("complete pilot response retains canonical output and blocks protected output even after an early delta",async()=>{
 for(const blocked of [false,true]){
  const events=[];const secret="synthetic-key-not-for-output";
  const body=prefix+(blocked?secret:prefix);
  const e=withTextProviderFailover(env({BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true"},async()=>{throw Error("unexpected fallback");}),async()=>fixture([chunk({content:prefix}),chunk({content:blocked?secret:prefix}),chunk({},"stop"),"[DONE]"]));
  const result=await e.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"fixture"}],max_tokens:8192},{lunaLongOutput:true,onDraft:e=>events.push(e)});
  assert.equal(Boolean(result.borProtectedOutput),blocked);
  assert.equal(result.response,blocked?"":body);
  assert.ok(events.some(e=>e.type==="draft_delta"));
  assert.ok(!events.map(e=>e.text||"").join("").includes(secret));
  if(blocked)assert.equal(events.at(-1).type,"draft_reset");
 }
});

test("oversized credentials keep preview final-only without disclosing credential details",()=>{
 const secret="x".repeat(5000), events=[];
 const draft=createGuardedDraft({TEST_SECRET:secret},[],event=>events.push(event));
 draft.push(prefix.repeat(5));
 assert.equal(draft.diagnosticStatus(),"final_only_guard");
 assert.deepEqual(events,[]);
 assert.equal(draft.finish(prefix.repeat(5)),true);
 assert.equal(draft.diagnosticStatus(),"final_only_guard");
});
