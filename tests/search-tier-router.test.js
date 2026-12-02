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
