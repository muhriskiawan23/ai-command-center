import test from "node:test";
import assert from "node:assert/strict";
import {prepareExaPublicRelease,assertExaPublicParity,EXA_PUBLIC_PROFILE} from "../scripts/exa-public-release.mjs";

const enable="CONFIRM_BOR_AI_EXA_PUBLIC_RELEASE",disable="CONFIRM_BOR_AI_EXA_PUBLIC_ROLLBACK";
const base={BOR_WEB_SEARCH_MODE:"v2",BOR_EXA_OWNER_SMOKE_ENABLED:"true",SEARCH_SHARED_BUDGET_ENABLED:"true",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"12",BOR_WEB_SEARCH_KILL_SWITCH:"false",URL_READER_ENABLED:"true",URL_READER_PROVIDER:"tavily",TAVILY_EXTRACT_DAILY_URL_LIMIT:"8",BOR_TEXT_LUNA_PRIMARY:"true",BOR_IMAGES_ENABLED:"false"};
const secrets=["EXA_API_KEY","TAVILY_API_KEY","BOR_TEXT_BACKUP_API_KEY"];
const version=(vars,keys=secrets)=>({resources:{bindings:[...Object.entries(vars).map(([name,text])=>({name,type:"plain_text",text})),...keys.map(name=>({name,type:"secret_text"})),{name:"DB",type:"d1",id:"synthetic-db"}]}});
const config=vars=>({name:"ai-command-center",vars:{...vars}});
const {BOR_EXA_OWNER_SMOKE_ENABLED:_,...off}=base;
const publicVars={...off,BOR_WEB_SEARCH_MODE:"tiered",...EXA_PUBLIC_PROFILE};
const guestKeys=[...secrets,"BOR_GUEST_SESSION_SECRET"];

test("default keeps v2 owner diagnostic and does not request a secret upload",()=>{
  const result=prepareExaPublicRelease(config(base),version(base).resources.bindings);
  assert.deepEqual(result.config,config(base));assert.equal(result.uploadGuestSecret,false);
  assert.equal(result.signedGuest,false);
  assert.doesNotThrow(()=>assertExaPublicParity(version(base),version(base)));
});
test("explicit enable requires confirmation, disabled diagnostic, metering and exact bounded profile",()=>{
  const bindings=version(base).resources.bindings;
  assert.throws(()=>prepareExaPublicRelease(config(off),bindings,"enable","disable"));
  assert.throws(()=>prepareExaPublicRelease(config(base),bindings,"enable","unchanged",enable));
  assert.throws(()=>prepareExaPublicRelease(config(base),bindings,"enable","disable",enable));
  assert.throws(()=>prepareExaPublicRelease(config(off),version({...base,SEARCH_SHARED_BUDGET_ENABLED:"false"}).resources.bindings,"enable","disable",enable));
  const result=prepareExaPublicRelease(config(off),bindings,"enable","disable",enable);
  assert.deepEqual(result.config.vars,publicVars);assert.equal(result.uploadGuestSecret,true);assert.equal(result.signedGuest,true);
  assert.equal(assertExaPublicParity(version(base),version(publicVars,guestKeys),"enable","disable").bindingCount,version(publicVars,guestKeys).resources.bindings.length);
  assert.throws(()=>assertExaPublicParity(version(base),version(publicVars),"enable","disable"));
  for(const changes of [{SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"31"},{BOR_IMAGES_ENABLED:"true"},{TAVILY_EXTRACT_DAILY_URL_LIMIT:"7"},{BOR_TEXT_LUNA_PRIMARY:"false"},{UNREVIEWED:"true"},{BOR_EXA_OWNER_SMOKE_ENABLED:"true"}])
    assert.throws(()=>assertExaPublicParity(version(base),version({...publicVars,...changes},guestKeys),"enable","disable"));
});
test("routine release preserves tiered profile and existing signing secret; rollback is explicit",()=>{
  const active=version(publicVars,guestKeys);
  const baseline=config({...off,BOR_WEB_SEARCH_MODE:"tiered"});
  const next=prepareExaPublicRelease(baseline,active.resources.bindings);
  assert.deepEqual(next.config.vars,publicVars);assert.equal(next.uploadGuestSecret,false);
  assert.doesNotThrow(()=>assertExaPublicParity(active,active));
  assert.throws(()=>assertExaPublicParity(active,version(off,guestKeys)));
  assert.throws(()=>prepareExaPublicRelease(baseline,active.resources.bindings,"disable","unchanged"));
  const rollback=prepareExaPublicRelease(baseline,active.resources.bindings,"disable","unchanged",disable);
  assert.deepEqual(rollback.config.vars,off);assert.equal(rollback.signedGuest,false);
  assert.doesNotThrow(()=>assertExaPublicParity(active,version(off,guestKeys),"disable"));
  assert.throws(()=>assertExaPublicParity(active,version(off),"disable"));
  assert.equal(prepareExaPublicRelease(config(off),version(off,guestKeys).resources.bindings,"enable","disable",enable).uploadGuestSecret,false);
});
