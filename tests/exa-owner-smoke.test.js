import test from "node:test";
import assert from "node:assert/strict";
import {createD1} from "./e2e/harness.js";
import {handleExaOwnerSmoke} from "../src/exa-owner-smoke.js";
import {prepareExaOwnerSmoke,assertExaOwnerSmokeParity} from "../scripts/exa-owner-smoke-release.mjs";
const origin="https://app.getborai.com", owner="synthetic-owner", flag="BOR_EXA_OWNER_SMOKE_ENABLED";
const vars={BOR_WEB_SEARCH_MODE:"v2",BOR_WEB_SEARCH_KILL_SWITCH:"false",SEARCH_SHARED_BUDGET_ENABLED:"true",BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_WEB_SEARCH_PILOT_USER_IDS:owner};
const fixture=t=>{
  const DB=createD1(),calls=[];
  t.after(()=>DB.sqlite.close());
  const env={...vars,DB,[flag]:"true",EXA_API_KEY:"mock-exa",SEARCH_FETCHER:async(url,init)=>{
    calls.push({url,body:JSON.parse(init.body)});
    return Response.json({results:[{title:"Official university",url:"https://trisakti.ac.id/",highlights:["University information"]}]});
  }};
  return {env,calls,DB};
};
const request=(method="GET",base=origin,headerOrigin=origin)=>new Request(base+"/internal/exa-smoke",{method,headers:{Origin:headerOrigin}});
const session=async()=>({id:owner});
test("diagnostic is off by default and restricted to verified single owner, origin and v2",async t=>{
  const {env,calls}=fixture(t);
  for(const override of [{[flag]:undefined},{BOR_WEB_SEARCH_KILL_SWITCH:"true"},{BOR_WEB_SEARCH_MODE:"tiered"},{BOR_WEB_SEARCH_PUBLIC_ENABLED:"true"},{BOR_WEB_SEARCH_PILOT_USER_IDS:owner+",other"},{SEARCH_SHARED_BUDGET_ENABLED:"false"}])
    assert.equal((await handleExaOwnerSmoke(request("POST"),{...env,...override},session)).status,404);
  for(const user of [null,{id:"other"}])
    assert.equal((await handleExaOwnerSmoke(request("POST"),env,async()=>user)).status,404);
  assert.equal((await handleExaOwnerSmoke(request("POST","https://preview.example"),env,session)).status,404);
  assert.equal((await handleExaOwnerSmoke(request("POST",origin,"https://evil.example"),env,session)).status,403);
  for(const headers of [{Origin:"null"},{}]) {
    const rejected=await handleExaOwnerSmoke(new Request(origin+"/internal/exa-smoke",{method:"POST",headers}),env,session);
    assert.equal(rejected.status,403);
    assert.equal((await rejected.json()).error,"origin_invalid");
  }
  assert.equal(calls.length,0);
});
test("owner GET is inert; one fixed POST uses real adapter and durable meter without exposing key",async t=>{
  const {env,calls,DB}=fixture(t);
  const page=await handleExaOwnerSmoke(request(),env,session);
  assert.equal(page.status,200);assert.match(await page.text(),/Jalankan satu pengujian Exa/);
  assert.equal(page.headers.get("Referrer-Policy"),"same-origin");
  assert.match(page.headers.get("Content-Security-Policy"),/form-action 'self'/);
  assert.equal(calls.length,0);
  const first=await handleExaOwnerSmoke(request("POST"),env,session);
  assert.equal(first.status,200);
  assert.equal(first.headers.get("Referrer-Policy"),"no-referrer");
  const body=await first.json();assert.equal(body.ok,true);assert.equal(body.officialSource,true);assert.equal(body.attempts,1);
  assert.doesNotMatch(JSON.stringify(body),/mock-exa/);
  assert.equal(calls[0].url,"https://api.exa.ai/search");
  assert.equal(calls[0].body.query,"Universitas Trisakti official website");
  assert.equal(DB.sqlite.prepare("SELECT attempts FROM search_provider_usage WHERE provider='exa'").get().attempts,1);
  assert.equal((await handleExaOwnerSmoke(request("POST"),env,session)).status,429);
  assert.equal(calls.length,1);
});
test("release permits only explicitly reviewed owner diagnostic flag transition",()=>{
  const bindings=[...Object.entries(vars).map(([name,text])=>({name,text,type:"plain_text"})),{name:"EXA_API_KEY",type:"secret_text"}];
  const config={name:"ai-command-center",vars:{...vars}};
  assert.equal(prepareExaOwnerSmoke(config,bindings,"unchanged").vars[flag],undefined);
  assert.equal(prepareExaOwnerSmoke(config,bindings,"enable").vars[flag],"true");
  const added={name:flag,type:"plain_text",text:"true"},version=b=>({resources:{bindings:b}});
  assert.equal(assertExaOwnerSmokeParity(version(bindings),version([...bindings,added]),"enable").bindingCount,bindings.length+1);
  assert.throws(()=>assertExaOwnerSmokeParity(version(bindings),version([...bindings,added]),"unchanged"));
  assert.throws(()=>assertExaOwnerSmokeParity(version(bindings),version([...bindings,added,{name:"BOR_TIERED_SEARCH_ENABLED",type:"plain_text",text:"true"}]),"enable"));
  assert.throws(()=>prepareExaOwnerSmoke(config,bindings.filter(b=>b.name!=="EXA_API_KEY"),"enable"));
  assert.equal(prepareExaOwnerSmoke(config,[...bindings,added],"disable").vars[flag],undefined);
});
