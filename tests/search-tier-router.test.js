import test from "node:test";
import assert from "node:assert/strict";
import { createD1 } from "./e2e/harness.js";
import { runTieredSearch } from "../src/search-tier-router.js";
import { reserveSearchTurn, searchTurnLimit } from "../src/web-search-turn-quota.js";
import { consumeUsage } from "../src/daily-limits.js";

const now=Date.parse("2026-12-02T00:00:00Z"), day="2026-12-02";
const plan={category:"education",query:"public university information",queries:[]};
const user={id:"quota-user"}, usage={day,identitySubject:"user:quota-user"};
const guestUsage={day,identitySubject:"guest:quota-guest"};
const item={title:"Public source",url:"https://university.example/about",content:"Public source excerpt",highlights:["Public source excerpt"]};
function fixture(t,reply){
  const DB=createD1();t.after(()=>DB.sqlite.close());
  const calls=[];
  const env={DB,BOR_WEB_SEARCH_MODE:"tiered",BOR_TIERED_SEARCH_ENABLED:"true",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",
    BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10",BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"3",
    BOR_EXA_SEARCH_ENABLED:"true",SEARCH_SHARED_BUDGET_ENABLED:"true",EXA_API_KEY:"synthetic-exa",TAVILY_API_KEY:"synthetic-tavily",
    SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"12",
    SEARCH_FETCHER:async(url,init)=>{calls.push(url);return reply(url,init);}};
  const read=subject=>DB.sqlite.prepare("SELECT units FROM daily_usage WHERE day=? AND subject=?").get(day,subject)?.units??0;
  return {env,calls,read,DB};
}
test("tiered fallback charges one shared logical turn; each provider independently metered",async t=>{
  const f=fixture(t,url=>Response.json({results:url.includes("exa.ai")?[]:[item]}));
  const r=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(r.provider,"tavily");assert.equal(r.results.some(x=>x.ok),true);
  assert.equal(f.calls.length,2);assert.equal(f.read("feature:web-search:user:quota-user"),1);
  assert.equal(f.read("feature:web-search:exa-pool:free"),1);
  const rows=f.DB.sqlite.prepare("SELECT provider,attempts FROM search_provider_usage ORDER BY provider").all();
  assert.deepEqual(rows.map(x=>[x.provider,x.attempts]),[["exa",1],["tavily",1]]);
});
test("legacy reservation consumes same counter as tiered and cannot reset it",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));f.env.BOR_SEARCH_TURN_DAILY_LIMIT_USER="1";
  assert.equal(await reserveSearchTurn({...f.env,BOR_WEB_SEARCH_MODE:"legacy"},usage,user,"legacy",consumeUsage),true);
  const r=await runTieredSearch(f.env,usage,user,plan,{now});assert.equal(r.reason,"tier_quota_exhausted");
  assert.equal(f.calls.length,0);assert.equal(f.read("feature:web-search:user:quota-user"),1);
});
test("guest never falls back to Tavily; tier ceilings cannot be enlarged by claimed plan",async t=>{
  const f=fixture(t,()=>Response.json({results:[]}));f.env.BOR_SEARCH_TURN_DAILY_LIMIT_USER="100";f.env.BOR_SEARCH_TURN_DAILY_LIMIT_GUEST="100";
  assert.equal(searchTurnLimit(f.env,"user"),10);assert.equal(searchTurnLimit(f.env,"guest"),3);
  const r=await runTieredSearch(f.env,guestUsage,null,plan,{now});
  assert.equal(r.provider,"exa");assert.equal(f.calls.length,1);assert.equal(f.read("feature:web-search:guest:quota-guest"),1);
  assert.equal(f.read("feature:web-search:exa-pool:guest"),1);
});
test("feature off, kill switch, invalid identity, stale day and private query do not dispatch",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  for(const override of [{BOR_TIERED_SEARCH_ENABLED:"false"},{BOR_WEB_SEARCH_KILL_SWITCH:"true"},{BOR_SEPARATE_WEB_SEARCH_QUOTA:"false"},{SEARCH_SHARED_BUDGET_ENABLED:"false"}])
    assert.equal((await runTieredSearch({...f.env,...override},usage,user,plan,{now})).reason,"tier_search_disabled");
  assert.equal((await runTieredSearch(f.env,{...usage,identitySubject:"user:other"},user,plan,{now})).reason,"tier_quota_exhausted");
  assert.equal((await runTieredSearch(f.env,{...usage,day:"2026-12-01"},user,plan,{now})).reason,"tier_quota_unavailable");
  assert.equal((await runTieredSearch(f.env,usage,user,{...plan,query:"password: private"}, {now})).reason,"query_without_search_terms");
  assert.equal(f.calls.length,0);
});
test("Exa permission failure is terminal, not a fallback to Tavily",async t=>{
  const f=fixture(t,()=>new Response("synthetic permission rejection",{status:403}));
  const r=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(r.reason,"provider_permission_error");assert.equal(f.calls.length,1);assert.equal(f.read("feature:web-search:user:quota-user"),1);
});

test("guest capacity exhaustion preserves each guest's personal quota without upstream calls",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  await consumeUsage(f.env,day,"feature:web-search:exa-pool:guest",10,10);
  for(const identitySubject of ["guest:quota-guest","guest:other-guest"]){
    const r=await runTieredSearch(f.env,{day,identitySubject},null,plan,{now});
    assert.equal(r.reason,"provider_capacity_unavailable");
    assert.equal(r.diagnostics.personalTurnReleased,true);
    assert.equal(f.read("feature:web-search:"+identitySubject),0);
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.read("feature:web-search:exa-pool:guest"),10);
  // The separate Free pool is still available.
  assert.equal((await runTieredSearch(f.env,usage,user,plan,{now})).results.some(x=>x.ok),true);
  assert.equal(f.read("feature:web-search:user:quota-user"),1);
});
test("both providers locally exhausted refund exactly the provisional Free turn",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  await consumeUsage(f.env,day,"feature:web-search:exa-pool:free",20,20);
  f.DB.sqlite.prepare("INSERT INTO search_provider_usage(day,provider,attempts,updated_at) VALUES (?,?,?,?)").run(day,"tavily",12,Math.floor(now/1000));
  await consumeUsage(f.env,day,"feature:web-search:user:quota-user",2,10);
  const r=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(r.reason,"provider_capacity_unavailable");
  assert.equal(f.read("feature:web-search:user:quota-user"),2);
  assert.equal(f.calls.length,0);
});
test("global Exa refusal releases its pool reservation and personal turn",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  f.DB.sqlite.prepare("INSERT INTO search_provider_usage(day,provider,attempts,updated_at) VALUES (?,?,?,?)").run(day,"exa",30,Math.floor(now/1000));
  const r=await runTieredSearch(f.env,guestUsage,null,plan,{now});
  assert.equal(r.reason,"provider_capacity_unavailable");
  assert.equal(f.read("feature:web-search:guest:quota-guest"),0);
  assert.equal(f.read("feature:web-search:exa-pool:guest"),0);
  assert.equal(f.read("feature:web-search:exa-personal:guest:quota-guest"),0);
  assert.equal(f.calls.length,0);
});
test("an actual empty Exa result followed by local Tavily exhaustion retains the personal charge",async t=>{
  const f=fixture(t,()=>Response.json({results:[]}));
  f.DB.sqlite.prepare("INSERT INTO search_provider_usage(day,provider,attempts,updated_at) VALUES (?,?,?,?)").run(day,"tavily",12,Math.floor(now/1000));
  const r=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(r.reason,"provider_daily_budget_exhausted");
  assert.equal(f.read("feature:web-search:user:quota-user"),1);
  assert.equal(f.calls.length,1);
});

test("guest pool exhaustion preserves personal turns across independent guests",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  await consumeUsage(f.env,day,"feature:web-search:exa-pool:guest",10,10);
  for(const identitySubject of ["guest:first","guest:second","guest:first"]){
    const r=await runTieredSearch(f.env,{day,identitySubject},null,plan,{now});
    assert.equal(r.reason,"provider_capacity_unavailable");
    assert.equal(r.diagnostics.personalTurnReleased,true);
    assert.equal(f.read("feature:web-search:"+identitySubject),0);
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.read("feature:web-search:exa-pool:guest"),10);
});
test("Free uses Tavily if Exa pool full; both full preserve personal allowance",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  await consumeUsage(f.env,day,"feature:web-search:exa-pool:free",20,20);
  const result=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(result.provider,"tavily");
  assert.equal(f.read("feature:web-search:user:quota-user"),1);
  f.env.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY="2";
  const next=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(next.reason,"provider_capacity_unavailable");
  assert.equal(f.read("feature:web-search:user:quota-user"),1);
  assert.deepEqual(f.calls,["https://api.tavily.com/search"]);
});

test("unconfirmed refund fails closed without claiming allowance was restored",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  await consumeUsage(f.env,day,"feature:web-search:exa-pool:guest",10,10);
  const prepare=f.env.DB.prepare.bind(f.env.DB);
  f.env.DB.prepare=sql=>{
    if(sql.startsWith("UPDATE daily_usage SET units = MAX("))return {bind:()=>({run:async()=>({success:false,meta:{changes:0}})})};
    return prepare(sql);
  };
  const r=await runTieredSearch(f.env,guestUsage,null,plan,{now});
  assert.equal(r.reason,"tier_quota_unavailable");
  assert.notEqual(r.diagnostics.personalTurnReleased,true);
  assert.equal(f.read("feature:web-search:guest:quota-guest"),1);
  assert.equal(f.calls.length,0);
});

 test("Exa personal limit is one per guest identity; independent guest remains admitted",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  assert.equal((await runTieredSearch(f.env,guestUsage,null,plan,{now})).provider,"exa");
  assert.equal((await runTieredSearch(f.env,guestUsage,null,plan,{now})).reason,"tier_quota_exhausted");
  assert.equal(f.read("feature:web-search:exa-personal:guest:quota-guest"),1);
  assert.equal(f.read("feature:web-search:guest:quota-guest"),1);
  assert.equal((await runTieredSearch(f.env,{day,identitySubject:"guest:independent"},null,plan,{now})).results.some(x=>x.ok),true);
  assert.equal(f.calls.length,2);
});
test("Free Exa allowance is three logical searches; Tavily does not consume Exa quota",async t=>{
  const f=fixture(t,()=>Response.json({results:[item]}));
  for(let i=0;i<3;i++) assert.equal((await runTieredSearch(f.env,usage,user,plan,{now})).provider,"exa");
  assert.equal((await runTieredSearch(f.env,usage,user,plan,{now})).provider,"tavily");
  assert.equal(f.read("feature:web-search:exa-personal:user:quota-user"),3);
  assert.equal(f.read("feature:web-search:user:quota-user"),4);
  assert.equal(f.read("feature:web-search:exa-pool:free"),3);
  assert.deepEqual(f.calls,[...Array(3).fill("https://api.exa.ai/search"),"https://api.tavily.com/search"]);
});


test("OpenAI is a separately reserved, owner-pilot-only fallback after empty Exa and Tavily results",async t=>{
  const f=fixture(t,()=>Response.json({results:[]}));
  f.env.BOR_WEB_SEARCH_OPENAI_TIER_FALLBACK_ENABLED="true";
  f.env.BOR_WEB_SEARCH_PILOT_USER_IDS="quota-user";
  f.env.BOR_WEB_SEARCH_USER_DAILY_CALLS="1";
  f.env.BOR_WEB_SEARCH_DAILY_CALLS="1";
  f.env.BOR_WEB_SEARCH_DAILY_MICRO_USD="260000";
  f.env.BOR_WEB_SEARCH_MONTHLY_MICRO_USD="260000";
  f.env.BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD="260000";
  f.env.BOR_WEB_SEARCH_OPENAI_MODEL="gpt-6-luna";
  f.env.BOR_WEB_SEARCH_OPENAI_KEY="synthetic-openai-key";
  let openAiCalls=0;
  f.env.WEB_SEARCH_V2_FETCHER=async(url,init)=>{
    openAiCalls++;
    assert.equal(url,"https://api.openai.com/v1/responses");
    const request=JSON.parse(init.body);
    assert.equal(request.store,false);
    assert.equal(request.tool_choice.type,"web_search");
    const answer="Synthetic OpenAI web evidence for the public university question.";
    return Response.json({status:"completed",output:[
      {type:"web_search_call",status:"completed"},
      {type:"message",role:"assistant",content:[{type:"output_text",text:answer,annotations:[
        "https://example.edu/about","https://example.org/university"
      ].map(url=>({type:"url_citation",url,title:"Synthetic source",start_index:0,end_index:answer.length}))}]}
    ]});
  };
  const result=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(result.provider,"openai");
  assert.equal(result.results.length,2);
  assert.ok(result.results.every(item=>item.ok&&item.content.includes("Synthetic OpenAI")));
  assert.equal(f.calls.length,2);
  assert.equal(openAiCalls,1);
  assert.equal(f.read("feature:web-search:user:quota-user"),1);
  const ledger=f.DB.sqlite.prepare("SELECT calls,reserved_micro_usd FROM web_search_v2_usage WHERE day=?").get(day);
  assert.deepEqual({...ledger},{calls:1,reserved_micro_usd:260000});
});

test("OpenAI tier fallback stays closed without its explicit flag and owner pilot allowlist",async t=>{
  const f=fixture(t,()=>Response.json({results:[]}));
  f.env.BOR_WEB_SEARCH_PILOT_USER_IDS="quota-user";
  f.env.BOR_WEB_SEARCH_USER_DAILY_CALLS="1";
  f.env.BOR_WEB_SEARCH_OPENAI_KEY="synthetic-openai-key";
  let calls=0;f.env.WEB_SEARCH_V2_FETCHER=async()=>{calls++;throw Error("must not dispatch");};
  const result=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.notEqual(result.provider,"openai");
  assert.equal(calls,0);
  const denied=fixture(t,()=>Response.json({results:[]}));
  denied.env.BOR_WEB_SEARCH_OPENAI_TIER_FALLBACK_ENABLED="true";
  denied.env.BOR_WEB_SEARCH_PILOT_USER_IDS="someone-else";
  denied.env.BOR_WEB_SEARCH_USER_DAILY_CALLS="1";
  denied.env.BOR_WEB_SEARCH_OPENAI_KEY="synthetic-openai-key";
  denied.env.BOR_WEB_SEARCH_DAILY_CALLS="1";
  denied.env.BOR_WEB_SEARCH_DAILY_MICRO_USD="260000";
  denied.env.BOR_WEB_SEARCH_MONTHLY_MICRO_USD="260000";
  denied.env.BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD="260000";
  let deniedCalls=0;denied.env.WEB_SEARCH_V2_FETCHER=async()=>{deniedCalls++;throw Error("must not dispatch");};
  const deniedResult=await runTieredSearch(denied.env,usage,user,plan,{now});
  assert.notEqual(deniedResult.provider,"openai");
  assert.equal(deniedCalls,0);
});

test("OpenAI tier fallback does not bypass an upstream provider permission error",async t=>{
  const f=fixture(t,()=>new Response("synthetic permission rejection",{status:403}));
  f.env.BOR_WEB_SEARCH_OPENAI_TIER_FALLBACK_ENABLED="true";
  f.env.BOR_WEB_SEARCH_PILOT_USER_IDS="quota-user";
  f.env.BOR_WEB_SEARCH_USER_DAILY_CALLS="1";
  f.env.BOR_WEB_SEARCH_OPENAI_KEY="synthetic-openai-key";
  f.env.BOR_WEB_SEARCH_DAILY_CALLS="1";
  f.env.BOR_WEB_SEARCH_DAILY_MICRO_USD="260000";
  f.env.BOR_WEB_SEARCH_MONTHLY_MICRO_USD="260000";
  f.env.BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD="260000";
  let calls=0;f.env.WEB_SEARCH_V2_FETCHER=async()=>{calls++;throw Error("must not dispatch");};
  const result=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(result.reason,"provider_permission_error");
  assert.equal(calls,0);
});
test("unconfigured OpenAI fallback is rejected before consuming a logical search turn",async t=>{
  const f=fixture(t,()=>{throw Error("no upstream provider should be called");});
  f.env.BOR_WEB_SEARCH_OPENAI_TIER_FALLBACK_ENABLED="true";
  f.env.BOR_WEB_SEARCH_PILOT_USER_IDS="quota-user";
  f.env.BOR_WEB_SEARCH_USER_DAILY_CALLS="1";
  f.env.EXA_API_KEY="";
  f.env.TAVILY_API_KEY="";
  // Deliberately omit the OpenAI key and its budget reservation settings.
  const result=await runTieredSearch(f.env,usage,user,plan,{now});
  assert.equal(result.reason,"provider_not_configured");
  assert.equal(f.calls.length,0);
  assert.equal(f.read("feature:web-search:user:quota-user"),0);
});
