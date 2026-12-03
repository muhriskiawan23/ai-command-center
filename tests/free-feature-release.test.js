import test from "node:test";
import assert from "node:assert/strict";
import {EXA_PUBLIC_PROFILE} from "../scripts/exa-public-release.mjs";
import {FREE_FEATURE_PROFILE,prepareFreeFeatureRelease,assertFreeFeatureParity} from "../scripts/free-feature-release.mjs";
const base={...EXA_PUBLIC_PROFILE,BOR_WEB_SEARCH_MODE:"tiered",BOR_WEB_SEARCH_KILL_SWITCH:"false",SEARCH_SHARED_BUDGET_ENABLED:"true",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"12",URL_READER_ENABLED:"true",URL_READER_PROVIDER:"tavily",TAVILY_EXTRACT_DAILY_URL_LIMIT:"8",BOR_TEXT_LUNA_PRIMARY:"true",BOR_TEXT_AI_DAILY_USD_LIMIT:"0.10",BOR_IMAGES_ENABLED:"false",VISION_DAILY_LIMIT_USER:"8",VISION_DAILY_LIMIT_GLOBAL:"40"};
const version=vars=>({resources:{bindings:[...Object.entries(vars).map(([name,text])=>({name,text,type:"plain_text"})),...["EXA_API_KEY","TAVILY_API_KEY","BOR_GUEST_SESSION_SECRET"].map(name=>({name,type:"secret_text"})),{name:"DB",type:"d1",id:"synthetic"}]}});
const config=vars=>({name:"ai-command-center",vars:{...vars}});
const enabled={...base,...FREE_FEATURE_PROFILE};
test("Free release opts in only to the exact five bindings and retains all Exa settings",()=>{
  assert.deepEqual(prepareFreeFeatureRelease(config(base),version(base).resources.bindings),config(base));
  assert.deepEqual(prepareFreeFeatureRelease(config(base),version(base).resources.bindings,"enable"),config(enabled));
  assert.equal(assertFreeFeatureParity(version(base),version(enabled),"enable").bindingCount,version(enabled).resources.bindings.length);
  assert.throws(()=>assertFreeFeatureParity(version(base),version({...enabled,BOR_FILE_DAILY_LIMIT_USER:"6"}),"enable"));
  assert.throws(()=>assertFreeFeatureParity(version(base),version({...enabled,TAVILY_EXTRACT_DAILY_URL_LIMIT:"7"}),"enable"));
  assert.throws(()=>assertFreeFeatureParity(version(base),version({...enabled,BOR_TEXT_AI_DAILY_USD_LIMIT:"0.11"}),"enable"));
  assert.throws(()=>prepareFreeFeatureRelease(config(base),version({...base,VISION_DAILY_LIMIT_USER:"9"}).resources.bindings,"enable"));
  assert.throws(()=>prepareFreeFeatureRelease(config(base),version(base).resources.bindings,"enable","disable"));
});
test("routine releases preserve active Free quotas and explicit disable removes only reviewed fields",()=>{
  assert.deepEqual(prepareFreeFeatureRelease(config(base),version(enabled).resources.bindings),config(enabled));
  assert.doesNotThrow(()=>assertFreeFeatureParity(version(enabled),version(enabled)));
  assert.throws(()=>assertFreeFeatureParity(version(enabled),version(base)));
  assert.deepEqual(prepareFreeFeatureRelease(config(base),version(enabled).resources.bindings,"disable"),config(base));
  assert.doesNotThrow(()=>assertFreeFeatureParity(version(enabled),version(base),"disable"));
  assert.throws(()=>assertFreeFeatureParity(version(enabled),version({...base,UNRELATED:"true"}),"disable"));
});
