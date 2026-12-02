import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { searchTurnLimit, searchTurnSubject, searchAccountUnits, reserveSearchTurn } from "../src/web-search-turn-quota.js";
import { consumeUsage, enforceDailyLimits, refundUsage } from "../src/daily-limits.js";
import { startHarness, seedSession } from "./e2e/harness.js";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE daily_usage(day TEXT,subject TEXT,units INTEGER,updated_at INTEGER,PRIMARY KEY(day,subject))");
  const DB = { prepare(sql) { return { bind(...args) { return {
    first: async () => sqlite.prepare(sql).get(...args) || null,
    run: async () => sqlite.prepare(sql).run(...args)
  }; } }; } };
  const env = { DB, BOR_SEPARATE_WEB_SEARCH_QUOTA: "true", BOR_SEARCH_TURN_DAILY_LIMIT_USER: "2", BOR_SEARCH_TURN_DAILY_LIMIT_GUEST: "1", SEARCH_SHARED_BUDGET_ENABLED: "true", DAILY_LIMIT_USER: "3", DAILY_LIMIT_GLOBAL: "10" };
  const user = { id: "a" }, usage = { day: "2026-12-02", identitySubject: "user:a" };
  const run = (u=usage,a=user,path="legacy") => reserveSearchTurn(env,u,a,path,consumeUsage);
  const read = (subject,day=usage.day) => sqlite.prepare("SELECT units FROM daily_usage WHERE subject=? AND day=?").get(subject,day)?.units ?? 0;
  return {env,user,usage,run,read};
}
test("feature off preserves weighted personal units and does not access DB",async t=>{
  const f=fixture(t); delete f.env.BOR_SEPARATE_WEB_SEARCH_QUOTA; delete f.env.DB;
  assert.equal(await f.run(),true);assert.equal(searchAccountUnits(f.env,4,1),4);
});
test("legacy and V2 share logical account counter; other account and UTC day independent",async t=>{
  const f=fixture(t);assert.equal(await f.run(),true);assert.equal(await f.run(f.usage,f.user,"v2"),true);assert.equal(await f.run(),false);
  assert.equal(await f.run({ ...f.usage,identitySubject:"user:b" },{id:"b"}),true);
  assert.equal(await f.run({...f.usage,day:"2026-12-03"}),true);
  assert.equal(f.read(searchTurnSubject("user:a")),2);
});
test("unknown, missing and zero limits fail closed",async t=>{
  const f=fixture(t);
  for (const x of [undefined,"","0","-1","1.2","1001","1e2","NaN"]) {f.env.BOR_SEARCH_TURN_DAILY_LIMIT_USER=x;assert.equal(searchTurnLimit(f.env,"user"),0);assert.equal(await f.run(),false);}
  assert.equal(searchTurnLimit(f.env,"pro"),0);
});
test("guest V2 denied; legacy guest allowance independent",async t=>{
  const f=fixture(t),g={day:f.usage.day,identitySubject:"guest:g"};
  assert.equal(await f.run(g,null,"v2"),false);assert.equal(await f.run(g,null),true);assert.equal(await f.run(g,null),false);assert.equal(await f.run(),true);
});
test("invalid identity, unknown route, missing provider guard and missing DB deny",async t=>{
  const f=fixture(t);assert.equal(await f.run({...f.usage,identitySubject:"user:b"}),false);assert.equal(await f.run(f.usage,f.user,"unknown"),false);
  delete f.env.SEARCH_SHARED_BUDGET_ENABLED;assert.equal(await f.run(),false);
  f.env.SEARCH_SHARED_BUDGET_ENABLED="true";delete f.env.DB;assert.equal(await f.run(),false);
  f.env.DB={prepare(){throw Error("synthetic failure");}};assert.equal(await f.run(),false);
});
test("atomic SQL caps parallel reservations",async t=>{
  const f=fixture(t);const results=await Promise.all(Array.from({length:25},()=>f.run()));
  assert.equal(results.filter(Boolean).length,2);assert.equal(f.read("feature:web-search:user:a"),2);
});
test("real daily-limits integration separates account only; global and guest-network weight retained",async t=>{
  const f=fixture(t),req=new Request("https://example.test/api/chat");
  const a=await enforceDailyLimits(f.env,req,f.user,2,null,null,1);
  assert.equal(a.ok,true);assert.equal(f.read("user:a",a.day),1);assert.equal(f.read("global",a.day),2);
  const g=await enforceDailyLimits(f.env,req,null,2,{subject:"guest:g",networkSubject:"guest-network:g",networkLimit:2},null,1);
  assert.equal(g.ok,true);assert.equal(f.read("guest:g",g.day),1);assert.equal(f.read("guest-network:g",g.day),2);assert.equal(f.read("global",g.day),4);
  const denied=await enforceDailyLimits(f.env,req,null,2,{subject:"guest:g",networkSubject:"guest-network:g",networkLimit:2},null,1);
  assert.equal(denied.ok,false);assert.equal(f.read("guest:g",g.day),1);assert.equal(f.read("global",g.day),4);
  await refundUsage(f.env,a.day,a.charges);assert.equal(f.read("user:a",a.day),0);assert.equal(f.read("global",a.day),2);
});
test("legacy route with synthetic provider: search exhaustion does not exhaust chat; status accurately reports search quota",async t=>{
  let calls=0;
  const app=await startHarness({extraEnv:{
    BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",BOR_SEARCH_TURN_DAILY_LIMIT_USER:"1",BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"0",
    BOR_WEB_SEARCH_MODE:"legacy",BOR_WEB_SEARCH_KILL_SWITCH:"false",SEARCH_PROVIDER:"tavily",TAVILY_API_KEY:"synthetic-test-key",
    SEARCH_SHARED_BUDGET_ENABLED:"true",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"10",DAILY_LIMIT_USER:"3",DAILY_LIMIT_GLOBAL:"10",
    URL_READER_ENABLED:"false",SEARCH_FETCHER:async()=>{calls++;return Response.json({results:[{url:"https://example.org/article",title:"Synthetic source",content:"Synthetic content for quota regression."}]});}
  }});
  t.after(()=>app.close());
  const token=seedSession(app.db,{id:"search-test-user",email:"search-test@example.com"});
  const headers={"Content-Type":"application/json",Origin:app.url,Cookie:"__Host-borai_session="+token};
  const post=message=>fetch(app.url+"/api/chat",{method:"POST",headers,body:JSON.stringify({message,language:"id"})});
  assert.equal((await post("Cari informasi tentang astronomi")).status,200);
  assert.equal(calls,1);
  assert.equal((await post("Cari informasi tentang tanaman")).status,200);
  assert.equal(calls,1);
  assert.equal((await post("halo")).status,200);
  const usage=await fetch(app.url+"/api/usage",{headers});
  assert.equal(usage.status,200);const data=await usage.json();
  assert.equal(data.used,3);assert.deepEqual(data.features.webSearch,{used:1,limit:1,remaining:0});
  const global=app.db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='global'").get();
  assert.equal(global.units,5);
});


test("V2 chat route with synthetic provider: logical quota blocks another provider dispatch and leaves plain chat available",async t=>{
  let providerCalls=0;
  const id="search-v2-test-user";
  const app=await startHarness({extraEnv:{
    BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",BOR_SEARCH_TURN_DAILY_LIMIT_USER:"1",BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"0",
    BOR_WEB_SEARCH_MODE:"v2",BOR_WEB_SEARCH_KILL_SWITCH:"false",BOR_WEB_SEARCH_PILOT_USER_IDS:id,
    BOR_WEB_SEARCH_USER_DAILY_CALLS:"3",BOR_WEB_SEARCH_DAILY_CALLS:"3",BOR_WEB_SEARCH_DAILY_MICRO_USD:"30",BOR_WEB_SEARCH_MONTHLY_MICRO_USD:"30",
    BOR_WEB_SEARCH_OPENAI_MODEL:"gpt-4.1-mini",BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD:"10",BOR_WEB_SEARCH_OPENAI_KEY:"synthetic-test-key",
    BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED:"false",DAILY_LIMIT_USER:"3",DAILY_LIMIT_GLOBAL:"10",URL_READER_ENABLED:"false",
    WEB_SEARCH_V2_FETCHER:async()=>{providerCalls++;return Response.json({error:{message:"synthetic provider rejection"}},{status:403});}
  }});
  t.after(()=>app.close());
  const original=app.env.AI.run.bind(app.env.AI);
  app.env.AI.run=async(model,payload,options)=>{
    if(payload?.messages?.[0]?.content?.startsWith("Decide if the latest message needs a public web lookup")){
      const {prompt}=JSON.parse(payload.messages[1].content);
      return {response:JSON.stringify({search:prompt!=="halo",category:"news",query:prompt,queries:[]})};
    }
    return original(model,payload,options);
  };
  const token=seedSession(app.db,{id,email:"search-v2-test@example.com"});
  const headers={"Content-Type":"application/json",Origin:app.url,Cookie:"__Host-borai_session="+token};
  const post=message=>fetch(app.url+"/api/chat",{method:"POST",headers,body:JSON.stringify({message,language:"id"})});
  const first=await post("Berita astronomi terbaru");
  assert.equal(first.status,200);
  assert.equal((await first.json()).workflow,"web-search-v2");
  assert.equal(providerCalls,1);
  const second=await post("Berita teknologi terbaru");
  assert.equal(second.status,200);
  const denied=await second.json();
  assert.equal(denied.workflow,"web-search-v2");
  assert.match(denied.response,/batas penggunaan|pemeriksaan akses/i);
  assert.equal(providerCalls,1);
  const normal=await post("halo");
  assert.equal(normal.status,200);
  assert.equal((await normal.json()).workflow,"single-agent");
  assert.equal(providerCalls,1);
  const usage=await fetch(app.url+"/api/usage",{headers});
  assert.equal(usage.status,200);
  const data=await usage.json();
  assert.equal(data.used,3);
  assert.deepEqual(data.features.webSearch,{used:1,limit:1,remaining:0});
  const providerLedger=app.db.sqlite.prepare("SELECT SUM(calls) AS calls,SUM(reserved_micro_usd) AS reserved FROM web_search_v2_usage").get();
  assert.equal(providerLedger.calls,1);
  assert.equal(providerLedger.reserved,10);
});
