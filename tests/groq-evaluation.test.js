import test from "node:test";
import assert from "node:assert/strict";
import {createD1} from "./e2e/harness.js";
import {createGroqEvaluationAdapter,GROQ_MODELS} from "../src/groq-evaluation.js";
const input={profile:"standard",messages:[{role:"user",content:"Halo, tes sintetis."}],maxCompletionTokens:128};
function setup(t,override={},status=200){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const calls=[];
 const env={DB,BOR_GROQ_EVALUATION_ENABLED:"true",BOR_GROQ_FREE_PLAN_VERIFIED:"true",BOR_GROQ_DATA_POLICY_VERIFIED:"true",GROQ_API_KEY:"synthetic-key",BOR_GROQ_DAILY_REQUESTS:"2",BOR_GROQ_DAILY_TOKENS:"10000",BOR_GROQ_MINUTE_REQUESTS:"2",BOR_GROQ_MINUTE_TOKENS:"8000",...override};
 const run=createGroqEvaluationAdapter(env,{now:()=>new Date("2026-12-02T00:00:00Z"),fetcher:async(url,opts)=>{
  const body=JSON.parse(opts.body);calls.push({url,body,redirect:opts.redirect});
  return new Response(JSON.stringify({model:body.model,choices:[{message:{content:"Jawaban sintetis",reasoning:"not user visible"},finish_reason:"stop"}],usage:{total_tokens:35}}),{status});
 }});
 return {run,calls,DB};
}
test("both models share conservative request cap; only final answer returned",async t=>{
 const {run,calls}=setup(t);
 const a=await run(input),b=await run({...input,profile:"reasoning"});
 assert.equal(a.ok,true);assert.equal(b.ok,true);
 assert.equal(a.model,GROQ_MODELS.standard);assert.equal(b.model,GROQ_MODELS.reasoning);
 assert.equal(a.response,"Jawaban sintetis");assert.equal("reasoning" in a,false);
 assert.equal(calls[0].redirect,"manual");
 assert.equal(calls[0].body.reasoning_effort,"low");
 assert.equal(calls[1].body.reasoning_effort,"medium");
 assert.equal((await run(input)).reason,"local_limit");assert.equal(calls.length,2);
});
test("no dispatch without approved free plan, data policy or valid caps",async t=>{
 for(const override of [{BOR_GROQ_FREE_PLAN_VERIFIED:"false"},{BOR_GROQ_DATA_POLICY_VERIFIED:"false"},{BOR_GROQ_DAILY_REQUESTS:"1001"},{GROQ_API_KEY:""}]){
  const {run,calls}=setup(t,override);assert.equal((await run(input)).reason,"disabled");assert.equal(calls.length,0);
 }
});
test("rate limit stops adapter instance without switching model",async t=>{
 const {run,calls}=setup(t,{},429);
 assert.equal((await run(input)).reason,"provider_limit");
 assert.equal((await run({...input,profile:"reasoning"})).reason,"provider_halted");
 assert.equal(calls.length,1);
});
test("attachments, oversized token cap and unlisted models never dispatch",async t=>{
 const {run,calls}=setup(t);
 for(const value of [{...input,profile:"unlisted"},{...input,maxCompletionTokens:1025},{...input,messages:[{role:"user",content:[{type:"image_url"}]}]}])assert.equal((await run(value)).reason,"unsupported_input");
 assert.equal(calls.length,0);
});
