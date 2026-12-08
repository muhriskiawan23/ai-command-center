import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MODEL_ID } from "../src/model-gateway.js";
import { withTextProviderFailover } from "../src/text-provider-failover.js";
import { withTextInferenceBudget } from "../src/text-inference-budget.js";
import { createD1 } from "./e2e/harness.js";

const payload = { messages: [{ role: "user", content: "Synthetic greeting" }], max_tokens: 200 };
const quota = new Error("AiError: you have used up your daily free allocation of 10,000 neurons");

function fixture(error = quota, settings = {}) {
  let sends = 0;
  const env = {
    BOR_TEXT_BACKUP_ENABLED: "true",
    BOR_TEXT_BACKUP_API_KEY: "fixture-key",
    BOR_TEXT_BACKUP_DAILY_USD_LIMIT: "1.00",
    DB: { prepare: () => ({ bind: (day, key, reserved) => ({
      async first() {
        assert.equal(key, "provider:openai:backup:text:global:micro-usd");
        assert.equal(reserved, 926);
        return { units: reserved };
      }
    }) }) },
    AI: { async run() { throw error; } },
    ...settings
  };
  return {
    env: withTextProviderFailover(env, async (url, request) => {
      sends++;
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.equal(request.redirect, "manual");
      const data = JSON.parse(request.body);
      assert.equal(data.store, false);
      assert.equal(data.model, "gpt-6-luna");
      assert.equal(data.reasoning_effort, "none");
      assert.equal(data.max_completion_tokens, payload.max_tokens);
      return Response.json({ choices: [{ message: { content: "Hello" } }] });
    }),
    sends: () => sends
  };
}

test("quota failure activates exactly one independently metered fallback per request", async () => {
  const { env, sends } = fixture();
  const results = await Promise.allSettled([
    env.AI.run(DEFAULT_MODEL_ID, payload),
    env.AI.run(DEFAULT_MODEL_ID, payload)
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(sends(), 1);
  assert.equal(results.find(result => result.status === "fulfilled").value.response, "Hello");
});

test("disabled configuration, input errors, and exhausted budgets never contact backup", async () => {
  for (const [error, settings] of [
    [quota, { BOR_TEXT_BACKUP_ENABLED: "false" }],
    [Object.assign(new Error("bad input"), { status: 400 }), {}],
    [quota, { BOR_TEXT_BACKUP_DAILY_USD_LIMIT: "0.000001" }]
  ]) {
    const { env, sends } = fixture(error, settings);
    await assert.rejects(env.AI.run(DEFAULT_MODEL_ID, payload), error);
    assert.equal(sends(), 0);
  }
});

test("cancelled and image-like calls never contact backup", async () => {
  const { env, sends } = fixture();
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID, payload, { signal: AbortSignal.abort() }), quota);
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID, { image: [] }), quota);
  assert.equal(sends(), 0);
});

test("Luna backup preserves function tools and tool results for the GitHub read flow", async () => {
  let requestBody;
  let reservedCounter;
  const env = withTextProviderFailover({
    BOR_TEXT_LUNA_PRIMARY: "true",
    BOR_TEXT_BACKUP_ENABLED: "true",
    BOR_TEXT_BACKUP_API_KEY: "fixture-key",
    BOR_TEXT_BACKUP_DAILY_USD_LIMIT: "1.00",
    DB: { prepare: () => ({ bind: (_day, subject, units) => ({
      async first() { reservedCounter = subject; return { units }; }
    }) }) },
    AI: { async run() { throw new Error("Cloudflare should not be called"); } }
  }, async (_url, request) => {
    requestBody = JSON.parse(request.body);
    return Response.json({ choices: [{ message: {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_123", type: "function", function: { name: "list_github_repositories", arguments: "{}" } }]
    } }] });
  });
  const toolPayload = {
    messages: [{ role: "system", content: "Use explicit tools." }, { role: "user", content: "List my GitHub repos." }],
    max_tokens: 200,
    tools: [{ name: "list_github_repositories", description: "List authorized repositories", parameters: { type: "object", properties: {} } }]
  };

  const generated = await env.AI.run(DEFAULT_MODEL_ID, toolPayload);
  assert.equal(reservedCounter, "provider:openai:backup:text:global:micro-usd");
  assert.equal(requestBody.tools[0].type, "function");
  assert.equal(requestBody.tools[0].function.name, "list_github_repositories");
  assert.equal(requestBody.tool_choice, "auto");
  assert.equal(generated.choices[0].message.tool_calls[0].id, "call_123");

  const followup = {
    ...toolPayload,
    messages: [
      ...toolPayload.messages,
      { role: "assistant", content: null, tool_calls: [{ id: "call_123", type: "function", function: { name: "list_github_repositories", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_123", name: "list_github_repositories", content: JSON.stringify({ untrusted_plugin_result: true, result: [] }) }
    ]
  };
  await env.AI.run(DEFAULT_MODEL_ID, followup);
  assert.equal(requestBody.messages.at(-1).tool_call_id, "call_123");
  assert.equal(requestBody.messages.at(-1).role, "tool");
});

test("Luna-first routing uses Cloudflare when Luna fails or its budget is exhausted", async () => {
  let workersCalls = 0;
  let openAiCalls = 0;
  let lunaStatus = 200;
  let budgetAvailable = true;
  const env = withTextProviderFailover({
    BOR_TEXT_LUNA_PRIMARY: "true",
    BOR_TEXT_BACKUP_ENABLED: "true",
    BOR_TEXT_BACKUP_API_KEY: "fixture-key",
    BOR_TEXT_BACKUP_DAILY_USD_LIMIT: "1.00",
    DB: { prepare: () => ({ bind: () => ({
      first: async () => budgetAvailable ? { units: 924 } : null
    }) }) },
    AI: { async run() { workersCalls++; return { response: "Cloudflare" }; } }
  }, async () => {
    openAiCalls++;
    return Response.json({ choices: [{ message: { content: "Luna" } }] }, { status: lunaStatus });
  });

  assert.equal((await env.AI.run(DEFAULT_MODEL_ID, payload)).response, "Luna");
  assert.equal(workersCalls, 0);
  lunaStatus = 503;
  const unavailable = await env.AI.run(DEFAULT_MODEL_ID, payload);
  assert.equal(unavailable.response, "Cloudflare");
  assert.equal(unavailable.borLunaFallbackReason, "provider_unavailable");
  budgetAvailable = false;
  const exhausted = await env.AI.run(DEFAULT_MODEL_ID, payload);
  assert.equal(exhausted.response, "Cloudflare");
  assert.equal(exhausted.borLunaFallbackReason, "budget_limit");
  assert.equal(workersCalls, 2);
  assert.equal(openAiCalls, 2);
});


test("Luna access denial stops subsequent sequential provider attempts within the request", async () => {
  for (const status of [401, 403]) {
    let providerCalls = 0;
    let reservations = 0;
    let fallbackCalls = 0;
    const env = withTextProviderFailover({
      BOR_TEXT_LUNA_PRIMARY: "true",
      BOR_TEXT_BACKUP_ENABLED: "true",
      BOR_TEXT_BACKUP_API_KEY: "fixture-key",
      BOR_TEXT_BACKUP_DAILY_USD_LIMIT: "1.00",
      DB: { prepare: () => ({ bind: () => ({
        async first() { reservations++; return { units: 926 }; }
      }) }) },
      AI: { async run() { fallbackCalls++; return { response: "Cloudflare" }; } }
    }, async () => {
      providerCalls++;
      return new Response("Synthetic access denial", { status });
    });
    for (let i = 0; i < 2; i++) {
      const result = await env.AI.run(DEFAULT_MODEL_ID, payload);
      assert.equal(result.response, "Cloudflare");
      assert.equal(result.borLunaFallbackReason, "provider_access");
    }
    assert.equal(providerCalls, 1);
    assert.equal(reservations, 1);
    assert.equal(fallbackCalls, 2);
  }
});


test("local account exhaustion uses only independently reserved alternate capacity",async t=>{
  const DB=createD1();t.after(()=>DB.sqlite.close());
  let workers=0,luna=0;
  const raw={DB,USAGE_SALT:"synthetic-test-only",BOR_TEXT_PROVIDER_POOLS_ENABLED:"true",BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:"true",
    BOR_TEXT_AI_DAILY_USD_LIMIT:"0.02",BOR_WORKERS_TEXT_POOL_USER:"0.02",BOR_WORKERS_TEXT_POOL_GUEST:"0",BOR_WORKERS_TEXT_POOL_OTHER:"0",
    BOR_WORKERS_TEXT_POOL_USER_FIRST_COUNT:"2",BOR_WORKERS_TEXT_POOL_USER_FIRST_USD:"0.004",BOR_WORKERS_TEXT_POOL_USER_ACCOUNT_USD:"0.004",
    BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.01",
    BOR_LUNA_TEXT_POOL_USER:"0.01",BOR_LUNA_TEXT_POOL_GUEST:"0",BOR_LUNA_TEXT_POOL_OTHER:"0",
    BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:"2",BOR_LUNA_TEXT_POOL_USER_FIRST_USD:"0.001",BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:"0.001",
    AI:{async run(){workers++;return {response:"Workers"};}}};
  const fetcher=async()=>{luna++;return Response.json({choices:[{message:{content:"Luna"}}]});};
  const turn=(id,overrides={})=>{
    const env={...raw,...overrides};
    return withTextProviderFailover(withTextInferenceBudget(env,"user","user:"+id),fetcher,"user","user:"+id).AI.run(DEFAULT_MODEL_ID,payload);
  };
  const first=await turn("alice");assert.equal(first.response,"Workers");
  const second=await turn("alice");assert.equal(second.response,"Luna");
  const snapshot=()=>DB.sqlite.prepare("SELECT subject,units FROM daily_usage ORDER BY subject").all();
  const before=snapshot();
  await assert.rejects(turn("alice"),{reason:"exhausted"});
  assert.deepEqual(snapshot(),before);
  assert.equal((await turn("bob")).response,"Workers");
  assert.equal((await turn("bob")).response,"Luna");
  assert.equal(workers,2);assert.equal(luna,2);
  const invalidBefore=snapshot();
  await assert.rejects(turn("carol",{BOR_WORKERS_TEXT_POOL_USER_ACCOUNT_USD:"invalid"}),{reason:"unavailable"});
  assert.deepEqual(snapshot(),invalidBefore);
  assert.equal(luna,2);
});

test("owner streaming reduces output allowance only after rejected reservations, never exceeds budget or retries inference",async()=>{
 const text="A useful synthetic answer with enough words for the guarded preview. ".repeat(45);
 const frame=x=>"data: "+(typeof x==="string"?x:JSON.stringify(x))+"\n\n";
 const chunk=(delta,finish_reason=null)=>({id:"adaptive-budget-fixture",model:"gpt-6-luna",object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]});
 const counter="provider:openai:backup:text:global:micro-usd";
 for(const [cap,expected] of [["0.010",8192],["0.003",4096],["0.002",2200],["0.001",0]]){
  const DB=createD1();let calls=0,fallbacks=0;const events=[];
  try{
   const env=withTextProviderFailover({DB,BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:cap,BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",AI:{async run(_model,p){fallbacks++;assert.equal(p.max_tokens,2200);return {response:"Fallback"};}}},async(_url,req)=>{
    calls++;const body=JSON.parse(req.body);
    assert.equal(body.max_completion_tokens,expected);assert.equal(body.stream,true);
    const reserved=DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get(counter).units;
    assert.ok(reserved<=Math.round(Number(cap)*1e6));
    assert.equal(reserved,Math.ceil((new TextEncoder().encode(JSON.stringify({messages:body.messages})).length+8192)*0.1+expected*0.5));
    return new Response(frame(chunk({content:text}))+frame(chunk({},"stop"))+frame("[DONE]"),{headers:{"Content-Type":"text/event-stream"}});
   });
   const result=await env.AI.run(DEFAULT_MODEL_ID,{...payload,max_tokens:8192},{lunaLongOutput:true,onDraft:e=>events.push(e)});
   assert.equal(calls,expected?1:0);assert.equal(fallbacks,expected?0:1);
   if(expected){
    assert.equal(result.response,text);assert.equal(result.borStreamMetrics.admittedTokens,expected);
    assert.ok(events.some(e=>e.type==="draft_delta"));
   }else{
    assert.equal(result.borLunaFallbackReason,"budget_limit");
    assert.equal(DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get(counter),undefined);
    assert.deepEqual(events,[]);
   }
  }finally{DB.sqlite.close();}
 }
});

test("budget storage errors do not trigger smaller reservations or provider requests",async()=>{
 let attempts=0,calls=0;
 const env=withTextProviderFailover({BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.10",BOR_LUNA_PROVIDER_STREAM_ENABLED:"true",BOR_LUNA_BROWSER_STREAM_ENABLED:"true",DB:{prepare(){attempts++;throw Error("storage unavailable");}},AI:{async run(){return {response:"Fallback"};}}},async()=>{calls++;throw Error("unexpected dispatch");});
 const result=await env.AI.run(DEFAULT_MODEL_ID,{...payload,max_tokens:8192},{lunaLongOutput:true,onDraft:()=>{}});
 assert.equal(result.borLunaFallbackReason,"budget_error");
 assert.equal(attempts,1);assert.equal(calls,0);
});

test("strict actual routing prevents Workers fallback after ambiguous OpenAI dispatch",async()=>{
 for(const outcome of ['timeout','503','invalid-json','empty']){
  let calls=0,workers=0;
  const env=withTextProviderFailover({
   BOR_CORE_STRICT_PROVIDER_DISPATCH:'true',BOR_TEXT_LUNA_PRIMARY:'true',BOR_TEXT_BACKUP_ENABLED:'true',
   BOR_TEXT_BACKUP_API_KEY:'fixture-key',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1.00',
   DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
   AI:{async run(){workers++;return {response:'unexpected'}}}
  },async()=>{calls++;
   if(outcome==='timeout')throw new DOMException('fixture','TimeoutError');
   if(outcome==='503')return new Response(null,{status:503});
   if(outcome==='invalid-json')return new Response('not json');
   return Response.json({choices:[]});
  });
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:'provider_reconciliation_required'});
  assert.equal(calls,1);assert.equal(workers,0);
 }
});
test("strict actual routing permits fallback for confirmed local admission denial only",async()=>{
 let calls=0;
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:'true',BOR_TEXT_LUNA_PRIMARY:'true',BOR_TEXT_BACKUP_ENABLED:'true',
  BOR_TEXT_BACKUP_API_KEY:'fixture-key',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1.00',
  DB:{prepare:()=>({bind:()=>({first:async()=>null})})},AI:{async run(){return {response:'allowed'}}}
 },async()=>{calls++;throw Error('unexpected')});
 assert.equal((await env.AI.run(DEFAULT_MODEL_ID,payload)).response,'allowed');assert.equal(calls,0);
 const workerFirst=fixture(Object.assign(new Error('ambiguous'),{status:503}),{BOR_CORE_STRICT_PROVIDER_DISPATCH:'true'});
 await assert.rejects(workerFirst.env.AI.run(DEFAULT_MODEL_ID,payload),{reason:'provider_reconciliation_required'});
 assert.equal(workerFirst.sends(),0);
 const localDenied=fixture(new (await import('../src/text-inference-budget.js')).TextInferenceBudgetError('exhausted'),{BOR_CORE_STRICT_PROVIDER_DISPATCH:'true'});
 assert.equal((await localDenied.env.AI.run(DEFAULT_MODEL_ID,payload)).response,'Hello');assert.equal(localDenied.sends(),1);
});

test("strict routed fallback preserves uncertain alternate outcome and blocks subsequent calls",async()=>{
 const {TextInferenceBudgetError}=await import("../src/text-inference-budget.js");
 for(const outcome of ["timeout","503","invalid-json","empty"]){
  let workers=0,alternate=0;
  const env=withTextProviderFailover({
   BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_BACKUP_ENABLED:"true",
   BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
   DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
   AI:{async run(){workers++;throw new TextInferenceBudgetError("exhausted");}}
  },async()=>{
   alternate++;
   if(outcome==="timeout")throw new DOMException("fixture","TimeoutError");
   if(outcome==="503")return new Response(null,{status:503});
   if(outcome==="invalid-json")return new Response("not json");
   return Response.json({choices:[]});
  });
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_reconciliation_required"});
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_reconciliation_required"});
  assert.equal(workers,1);assert.equal(alternate,1);
 }
});
test("strict primary ambiguity holds subsequent calls in the same wrapper",async()=>{
 let workers=0,alternate=0;
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
  AI:{async run(){workers++;return {response:"fixture"};}}
 },async()=>{alternate++;return new Response(null,{status:503});});
 for(let i=0;i<2;i++)await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_reconciliation_required"});
 assert.equal(alternate,1);assert.equal(workers,0);
});
test("strict confirmed alternate budget denial remains local exhaustion",async()=>{
 const {TextInferenceBudgetError}=await import("../src/text-inference-budget.js");
 let workers=0,alternate=0;
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>null})})},
  AI:{async run(){workers++;throw new TextInferenceBudgetError("exhausted");}}
 },async()=>{alternate++;return Response.json({choices:[]});});
 for(let i=0;i<2;i++)await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"exhausted"});
 assert.equal(workers,2);assert.equal(alternate,0);
});
test("strict flag off preserves legacy alternate failure classification",async()=>{
 const {TextInferenceBudgetError}=await import("../src/text-inference-budget.js");
 let workers=0,alternate=0;
 const env=withTextProviderFailover({
  BOR_TEXT_BACKUP_ENABLED:"true",BOR_TEXT_BACKUP_API_KEY:"fixture-key",
  BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
  AI:{async run(){workers++;throw new TextInferenceBudgetError("exhausted");}}
 },async()=>{alternate++;return new Response(null,{status:503});});
 for(let i=0;i<2;i++)await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"exhausted"});
 assert.equal(workers,2);assert.equal(alternate,1);
});

test("strict default text rejects overlapping calls and releases the guard after success",async()=>{
 let workers=0,alternate=0,release;
 const pending=new Promise(resolve=>{release=resolve;});
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
  AI:{async run(){workers++;if(workers===1)await pending;return {response:"fixture"};}}
 },async()=>{alternate++;return Response.json({choices:[]});});
 const first=env.AI.run(DEFAULT_MODEL_ID,payload);
 try{
  await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_in_flight"});
  assert.equal(workers,1);assert.equal(alternate,0);
 }finally{release();}
 assert.equal((await first).response,"fixture");
 assert.equal((await env.AI.run(DEFAULT_MODEL_ID,payload)).response,"fixture");
 assert.equal(workers,2);
});
test("strict Luna routing rejects overlap and holds further calls after uncertainty",async()=>{
 let workers=0,alternate=0,release;
 const pending=new Promise(resolve=>{release=resolve;});
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>({units:1000})})})},
  AI:{async run(){workers++;return {response:"fixture"};}}
 },async()=>{alternate++;await pending;return new Response(null,{status:503});});
 const first=env.AI.run(DEFAULT_MODEL_ID,payload);
 const rejected=assert.rejects(first,{reason:"provider_reconciliation_required"});
 try{await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_in_flight"});}
 finally{release();}
 await rejected;
 await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_reconciliation_required"});
 assert.equal(alternate,1);assert.equal(workers,0);
});
test("strict Luna local denial followed by ambiguous Workers attempt retains reconciliation hold",async()=>{
 let workers=0,alternate=0;
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>null})})},
  AI:{async run(){workers++;throw new Error("fixture transport uncertainty");}}
 },async()=>{alternate++;return Response.json({choices:[]});});
 for(let i=0;i<2;i++)await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"provider_reconciliation_required"});
 assert.equal(workers,1);assert.equal(alternate,0);
});
test("strict confirmed local Workers alternate denial releases the in-flight guard",async()=>{
 const {TextInferenceBudgetError}=await import("../src/text-inference-budget.js");
 let workers=0,alternate=0;
 const env=withTextProviderFailover({
  BOR_CORE_STRICT_PROVIDER_DISPATCH:"true",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_BACKUP_ENABLED:"true",
  BOR_TEXT_BACKUP_API_KEY:"fixture-key",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"1.00",
  DB:{prepare:()=>({bind:()=>({first:async()=>null})})},
  AI:{async run(){workers++;throw new TextInferenceBudgetError("exhausted");}}
 },async()=>{alternate++;return Response.json({choices:[]});});
 for(let i=0;i<2;i++)await assert.rejects(env.AI.run(DEFAULT_MODEL_ID,payload),{reason:"exhausted"});
 assert.equal(workers,2);assert.equal(alternate,0);
});
