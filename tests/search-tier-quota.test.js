import test from "node:test";
import assert from "node:assert/strict";
import { createD1 } from "./e2e/harness.js";
import { reserveTierSearch } from "../src/search-tier-quota.js";

const now=Date.parse("2026-12-02T00:00:00Z");
const req=(ip)=>new Request("https://example.invalid",{headers:{"CF-Connecting-IP":ip}});
const settings=(DB)=>({DB,USAGE_SALT:"synthetic-test-salt-not-a-secret",SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30"});

test("guest daily limit and separate Exa pool protect authenticated Free",async()=>{
  const DB=createD1();
  try{
    const env=settings(DB);
    for(let i=0;i<3;i++){
      const a=await reserveTierSearch(env,req("192.0.2.1"),null,"exa",now);
      assert.equal(a.allowed,true);
      await a.settle(1);await a.settle(1);
    }
    assert.equal((await reserveTierSearch(env,req("192.0.2.1"),null,"exa",now)).allowed,false);
    for(let i=2;i<=7;i++){
      const a=await reserveTierSearch(env,req("192.0.2."+i),null,"exa",now);
      assert.equal(a.allowed,true);await a.settle(1);
    }
    assert.equal((await reserveTierSearch(env,req("192.0.2.8"),null,"exa",now)).allowed,false);
    const free=await reserveTierSearch(env,req("192.0.2.1"),{id:"synthetic-free"},"exa",now);
    assert.equal(free.allowed,true);
    const pools=DB.sqlite.prepare("SELECT subject,units FROM daily_usage WHERE subject LIKE 'search:exa:pool:%' ORDER BY subject").all();
    assert.deepEqual(pools.map(x=>[x.subject,x.units]),[["search:exa:pool:free",2],["search:exa:pool:guest",9]]);
    assert.equal((await reserveTierSearch(env,req("192.0.2.1"),null,"exa",now+86400000)).allowed,true);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM daily_usage WHERE subject LIKE '%192.0.2.%'").get().n,0);
  }finally{DB.sqlite.close();}
});

test("Free quota is combined across providers, unverified paid claims do not grant access",async()=>{
  const DB=createD1();
  try{
    const env=settings(DB),user={id:"synthetic-free",plan:"pro"};
    assert.equal((await reserveTierSearch(env,req("192.0.2.1"),user,"openai",now)).allowed,false);
    const results=await Promise.all(Array.from({length:12},()=>reserveTierSearch(env,req("192.0.2.1"),user,"tavily",now)));
    assert.equal(results.filter(x=>x.allowed).length,10);
    assert.equal((await reserveTierSearch(env,req("192.0.2.1"),user,"exa",now)).allowed,false);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM daily_usage WHERE subject LIKE 'search:exa:pool:%'").get().n,0);
    assert.equal((await reserveTierSearch({},req("192.0.2.1"),user,"tavily",now)).allowed,false);
    assert.equal((await reserveTierSearch(env,req("192.0.2.1"),null,"tavily",now)).allowed,false);
  }finally{DB.sqlite.close();}
});
