import test from "node:test";
import assert from "node:assert/strict";
import { createD1 } from "./e2e/harness.js";
import { runTieredSearch } from "../src/search-tier-router.js";

const now=Date.parse("2026-12-02T00:00:00Z");
const req=new Request("https://example.invalid",{headers:{"CF-Connecting-IP":"192.0.2.4"}});
const plan={query:"public university information",category:"education"};
const item={title:"Official reference",url:"https://university.example/about",publishedDate:"2026-12-01",highlights:["Public university information"],content:"Public university information"};
const json=results=>Response.json({results});
function setup(DB,fetcher){return {DB,USAGE_SALT:"synthetic-test-salt-not-secret",BOR_WEB_SEARCH_MODE:"tiered",EXA_API_KEY:"synthetic-exa",TAVILY_API_KEY:"synthetic-tavily",SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"30",SEARCH_FETCHER:fetcher};}

test("guest only searches Exa and cannot use Tavily after an empty result",async()=>{
  const DB=createD1(),calls=[];
  try{
    const env=setup(DB,async url=>{calls.push(url);return json([]);});
    const result=await runTieredSearch(env,req,null,plan,{now});
    assert.equal(result.reason,"provider_empty_results");
    assert.deepEqual(calls,["https://api.exa.ai/search"]);
  }finally{DB.sqlite.close();}
});

test("Free can use budgeted Tavily fallback when Exa pool is unavailable",async()=>{
  const DB=createD1(),calls=[];
  try{
    const env=setup(DB,async url=>{calls.push(url);return json([item]);});
    env.SEARCH_DAILY_ATTEMPT_LIMIT_EXA="0";
    const result=await runTieredSearch(env,req,{id:"fake-free",plan:"pro"},plan,{now});
    assert.equal(result.provider,"tavily");
    assert.equal(result.results.some(x=>x.ok),true);
    assert.deepEqual(calls,["https://api.tavily.com/search"]);
    assert.equal(DB.sqlite.prepare("SELECT attempts FROM search_provider_usage WHERE provider='tavily'").get().attempts,1);
  }finally{DB.sqlite.close();}
});

test("no paid fallback, no requests on quota-store failure, kill switch or cancellation",async()=>{
  const DB=createD1(),calls=[];
  try{
    const env=setup(DB,async url=>{calls.push(url);return new Response("",{status:401});});
    const user={id:"fake-free"};
    const result=await runTieredSearch(env,req,user,plan,{now});
    assert.equal(result.reason,"provider_auth_error");
    assert.deepEqual(calls,["https://api.exa.ai/search"]);
    calls.length=0;
    assert.equal((await runTieredSearch({...env,DB:null},req,user,plan,{now})).reason,"tier_quota_unavailable");
    assert.equal((await runTieredSearch({...env,BOR_WEB_SEARCH_KILL_SWITCH:"true"},req,user,plan,{now})).reason,"tier_search_disabled");
    const controller=new AbortController();controller.abort();
    assert.equal((await runTieredSearch(env,req,user,plan,{now,signal:controller.signal})).reason,"search_cancelled");
    assert.deepEqual(calls,[]);
  }finally{DB.sqlite.close();}
});


test("tiered dispatch independently rejects private or malformed queries before quota or network",async()=>{
  const DB=createD1(),calls=[];
  try{
    const env=setup(DB,async url=>{calls.push(url);return json([item]);});
    for(const invalid of [{...plan,query:"contact owner@example.invalid"},{...plan,query:"password: mock-value"},{...plan,query:"see https://example.invalid/private"},{...plan,query:" "},{...plan,category:"unknown"},{...plan,query:"é".repeat(251)}]){
      assert.equal((await runTieredSearch(env,req,null,invalid,{now})).reason,"query_without_search_terms");
    }
    assert.equal(calls.length,0);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM daily_usage").get().n,0);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM search_provider_usage").get().n,0);
  }finally{DB.sqlite.close();}
});

test("tiered results drop credential-bearing citation URLs without a new provider call",async()=>{
  const DB=createD1(),calls=[];
  try{
    const env=setup(DB,async url=>{calls.push(url);return json([{...item,url:"https://example.com/private?token=synthetic-secret"}]);});
    const result=await runTieredSearch(env,req,{id:"synthetic-free"},plan,{now});
    assert.equal(result.reason,"provider_invalid_response");
    assert.equal(result.results.length,0);
    assert.doesNotMatch(JSON.stringify(result),/synthetic-secret/);
    assert.equal(calls.length,1);
  }finally{DB.sqlite.close();}
});
