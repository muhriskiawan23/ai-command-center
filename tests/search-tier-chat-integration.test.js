import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { createD1, seedSession } from "./e2e/harness.js";
import { publicActivity } from "../src/chat-search-progress.js";

const origin="https://bor.example";
const question="What is the latest synthetic product release?";
const source="https://example.com/release";
const snippet="The synthetic product release includes a new public documentation page.";
function setup(){
  const DB=createD1(),calls=[],modelInputs=[];
  const env={
    DB,BOR_WEB_SEARCH_MODE:"tiered",USAGE_SALT:"synthetic-test-salt-not-a-secret",
    BOR_TIERED_SEARCH_ENABLED:"true",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",BOR_EXA_SEARCH_ENABLED:"true",SEARCH_SHARED_BUDGET_ENABLED:"true",
    BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10",BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"3",
    EXA_API_KEY:"mock-exa",TAVILY_API_KEY:"mock-tavily",
    SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"30",
    async SEARCH_FETCHER(url,init){
      calls.push(url);
      assert.equal(JSON.parse(init.body).query,question);
      return Response.json({results:[{url:source,title:"Synthetic release",highlights:[snippet],content:snippet}]});
    },
    AI:{async run(_model,body){
      if(body.messages[0].content.includes("Decide if the latest message needs a public web lookup")){
        return {response:JSON.stringify({search:true,category:"technology",query:question})};
      }
      modelInputs.push(body.messages);
      return {response:snippet+" [1]"};
    }}
  };
  return {env,calls,modelInputs};
}
async function chat(env,token,extra={}){
  const res=await worker.fetch(new Request(origin+"/api/chat",{
    method:"POST",headers:{"Content-Type":"application/json",Origin:origin,
      "CF-Connecting-IP":"192.0.2.12",...(token?{Cookie:"__Host-borai_session="+token}:{})},
    body:JSON.stringify({message:question,language:"en",...extra})
  }),env);
  assert.equal(res.status,200);
  return res.json();
}

test("guest chat uses Exa, returns usable citations and enforces one personal Exa admission",async t=>{
  const {env,calls,modelInputs}=setup();t.after(()=>env.DB.sqlite.close());
  for(let i=0;i<1;i++){
    const result=await chat(env);
    assert.equal(result.workflow,"web-search-tiered");
    assert.equal(result.links.find(l=>l.url===source)?.ok,true);
    assert.equal(result.toolActivity.find(x=>x.tool==="web_search").provider,"Exa");
    assert.match(result.response,/\[1\]/);
  }
  assert.ok(modelInputs.some(x=>JSON.stringify(x).includes("snippet_only")));
  const limited=await chat(env);
  assert.equal(limited.toolActivity.find(x=>x.tool==="web_search").reason,"admission_unavailable");
  assert.deepEqual(calls,Array(1).fill("https://api.exa.ai/search"));
});

test("signed-in Free chat falls back only to Tavily, never trusts a submitted paid plan",async t=>{
  const {env,calls}=setup();t.after(()=>env.DB.sqlite.close());
  env.SEARCH_DAILY_ATTEMPT_LIMIT_EXA="0";
  const cookie=seedSession(env.DB,{id:"synthetic-user",email:"synthetic@example.invalid"});
  const result=await chat(env,cookie,{plan:"pro"});
  assert.equal(result.workflow,"web-search-tiered");
  assert.equal(result.toolActivity.find(x=>x.tool==="web_search").provider,"Tavily");
  assert.deepEqual(calls,["https://api.tavily.com/search"]);
  assert.equal(result.links.find(l=>l.url===source)?.ok,true);
  env.BOR_WEB_SEARCH_KILL_SWITCH="true";
  await chat(env,cookie);
  assert.equal(calls.length,1);
});

test("Exa activity is an allowlisted provider, arbitrary provider labels are not",()=>{
  assert.equal(publicActivity("web_search","running","Exa").provider,"Exa");
  assert.equal(publicActivity("web_search","running","unexpected").provider,undefined);
});

test("exhausted guest provider pool returns a capacity message and preserves personal search allowance",async t=>{
  const {env,calls}=setup();t.after(()=>env.DB.sqlite.close());
  const day=new Date().toISOString().slice(0,10);
  env.DB.sqlite.prepare("INSERT INTO daily_usage(day,subject,units,updated_at) VALUES (?,?,?,?)").run(day,"feature:web-search:exa-pool:guest",10,Math.floor(Date.now()/1000));
  const result=await chat(env);
  assert.equal(result.toolActivity.find(x=>x.tool==="web_search").reason,"provider_capacity_unavailable");
  assert.match(result.response,/personal search allowance was not deducted/);
  assert.equal(calls.length,0);
  assert.equal(env.DB.sqlite.prepare("SELECT SUM(units) AS units FROM daily_usage WHERE day=? AND subject LIKE 'feature:web-search:guest:%'").get(day).units,0);
});

// Browser sessions, not IP addresses, must be the identity for guest Exa.
test("signed guests on the same network have independent Exa allowances",async t=>{
  const {env,calls}=setup();t.after(()=>env.DB.sqlite.close());
  Object.assign(env,{BOR_SIGNED_GUEST_ENABLED:"true",BOR_GUEST_SESSION_SECRET:"synthetic-guest-session-secret-for-tests-only",BOR_GUEST_NETWORK_DAILY_SESSIONS:"10",BOR_GUEST_NETWORK_DAILY_UNITS:"150"});
  const headers={Origin:origin,"CF-Connecting-IP":"192.0.2.12"};
  async function mint(){
    const res=await worker.fetch(new Request(origin+"/api/guest/session",{method:"POST",headers}),env);
    assert.equal(res.status,200);
    const cookie=res.headers.get("Set-Cookie");assert.match(cookie,/^__Host-borai_guest=/);
    return cookie.split(";")[0];
  }
  async function guestChat(cookie){
    return worker.fetch(new Request(origin+"/api/chat",{method:"POST",headers:{...headers,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},body:JSON.stringify({message:question,language:"en"})}),env);
  }
  const a=await mint(),b=await mint();assert.notEqual(a,b);
  const missing=await guestChat(null);assert.equal(missing.status,409);assert.equal(calls.length,0);
  for(const cookie of [a,b]){
    const res=await guestChat(cookie);assert.equal(res.status,200);
    const data=await res.json();assert.equal(data.toolActivity.find(x=>x.tool==="web_search").provider,"Exa");
    assert.equal(data.links.find(l=>l.url===source)?.ok,true);
    const limited=await guestChat(cookie);assert.equal(limited.status,200);
    assert.equal((await limited.json()).toolActivity.find(x=>x.tool==="web_search").reason,"admission_unavailable");
  }
  assert.deepEqual(calls,Array(2).fill("https://api.exa.ai/search"));
  const rows=env.DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject LIKE 'feature:web-search:exa-personal:guest:%'").all();
  assert.equal(rows.length,2);assert.ok(rows.every(row=>row.units===1));
});
