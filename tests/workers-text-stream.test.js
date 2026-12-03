import test from "node:test";
import assert from "node:assert/strict";
import {readWorkersTextStream} from "../src/workers-text-stream.js";
import {withTextProviderFailover} from "../src/text-provider-failover.js";
import {withTextInferenceBudget} from "../src/text-inference-budget.js";
import {DEFAULT_MODEL_ID} from "../src/model-gateway.js";
import {createD1} from "./e2e/harness.js";

const enc=new TextEncoder();
const frame=x=>enc.encode("data: "+(typeof x==="string"?x:JSON.stringify(x))+"\n\n");
const answer="This synthetic answer describes a garden and its seasonal growth in useful detail. ".repeat(45);
function fromFrames(frames){return new ReadableStream({start(c){for(const f of frames)c.enqueue(frame(f));c.close();}});}

test("Workers stream decodes split UTF-8 chunks and ignores usage metadata",async()=>{
 const expected="Bunga 🌻 tumbuh";
 const bytes=frame({response:expected,p:"internal metadata"});
 const stream=new ReadableStream({start(c){for(let i=0;i<bytes.length;i++)c.enqueue(bytes.slice(i,i+1));c.enqueue(frame({response:null,usage:{completion_tokens:4}}));c.enqueue(frame("[DONE]"));c.close();}});
 const deltas=[];
 assert.equal(await readWorkersTextStream(stream,{onDelta:d=>deltas.push(d)}),expected);
 assert.deepEqual(deltas,[expected]);
});
test("Workers stream rejects incomplete, malformed or oversized output",async()=>{
 for(const frames of [[{response:"partial"}],[{response:"partial"},{error:"fixture"},"[DONE]"],[{response:{text:"invalid"}},"[DONE]"],[{response:"123456"},"[DONE]"]]){
  await assert.rejects(readWorkersTextStream(fromFrames(frames),{maxTextChars:5}));
 }
});

test("owner fallback emits genuine guarded chunks before provider completion, with atomic metering",async()=>{
 const DB=createD1();let calls=0,openai=0,release,finished=false;
 const gate=new Promise(r=>{release=r;});
 try{
  const env={DB,BOR_TEXT_AI_DAILY_USD_LIMIT:"0.02",BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.0001",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(model,p){
   calls++;assert.equal(model,DEFAULT_MODEL_ID);assert.equal(p.stream,true);assert.equal(p.max_tokens,2200);
   const reserved=DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get("provider:workers-ai:text:global:micro-usd");
   assert.ok(reserved?.units>0&&reserved.units<=20000);
   return new ReadableStream({start(c){c.enqueue(frame({response:answer.slice(0,2000)}));gate.then(()=>{finished=true;c.enqueue(frame({response:answer.slice(2000)}));c.enqueue(frame("[DONE]"));c.close();}).catch(()=>{});}});
  }}};
  const wrapped=withTextProviderFailover(withTextInferenceBudget(env),async()=>{openai++;throw Error("unexpected paid Luna request");});
  const events=[];
  const result=await wrapped.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"Synthetic test"}],max_tokens:8192},{signal:AbortSignal.timeout(5000),lunaLongOutput:true,onDraft:e=>{if(e.type==="draft_delta"&&!events.length){assert.equal(finished,false);release();}events.push(e);}});
  assert.equal(calls,1);assert.equal(openai,0);
  assert.equal(result.response,answer);assert.equal(result.borLunaFallbackReason,"budget_limit");
  assert.equal(result.borStreamMetrics.admittedTokens,2200);assert.equal(result.borStreamMetrics.providerChunks,2);
  assert.equal(result.borStreamMetrics.guard,"released");
  assert.ok(events.some(e=>e.type==="draft_delta"));assert.ok(events.every(e=>e.type!=="draft_reset"));
 }finally{release();DB.sqlite.close();}
});
test("owner fallback resets incomplete drafts without retrying paid inference; non-owner stays final-only",async()=>{
 const DB=createD1();let calls=0;const events=[];
 try{
  const env={DB,BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.0001",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(_model,p){calls++;return p.stream?fromFrames([{response:answer}]):{response:"final only"};}}};
  const wrapped=withTextProviderFailover(env,async()=>{throw Error("unexpected Luna request");});
  await assert.rejects(wrapped.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"Synthetic"}],max_tokens:8192},{lunaLongOutput:true,onDraft:e=>events.push(e)}),/incomplete workers stream/);
  assert.equal(calls,1);assert.equal(events[0].type,"draft_delta");assert.equal(events.at(-1).type,"draft_reset");
  const normal=await wrapped.AI.run(DEFAULT_MODEL_ID,{messages:[{role:"user",content:"Synthetic"}],max_tokens:200});
  assert.equal(normal.response,"final only");assert.equal(calls,2);assert.equal(normal.borStreamMetrics,undefined);
 }finally{DB.sqlite.close();}
});
