import test from "node:test";
import assert from "node:assert/strict";
import {inspectExaPublicReadiness} from "../scripts/exa-public-readiness.mjs";
const vals={SEARCH_SHARED_BUDGET_ENABLED:"true",BOR_WEB_SEARCH_KILL_SWITCH:"false",BOR_SIGNED_GUEST_ENABLED:"true",BOR_GUEST_NETWORK_DAILY_SESSIONS:"10",BOR_GUEST_NETWORK_DAILY_UNITS:"150",SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"12",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"1",BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10",URL_READER_ENABLED:"true",URL_READER_PROVIDER:"tavily",TAVILY_EXTRACT_DAILY_URL_LIMIT:"8",BOR_TEXT_LUNA_PRIMARY:"true",BOR_IMAGES_ENABLED:"false"};
const secrets=["EXA_API_KEY","TAVILY_API_KEY","BOR_GUEST_SESSION_SECRET"];
const version=(v=vals,s=secrets)=>({resources:{bindings:[...Object.entries(v).map(([name,text])=>({name,text,type:"plain_text"})),...s.map(name=>({name,type:"secret_text"}))]}});
test("preflight accepts only configured signed Guest and bounded provider budgets",()=>{
  assert.deepEqual(inspectExaPublicReadiness(version()),{ready:true,blockers:[]});
  const result=inspectExaPublicReadiness(version({...vals,BOR_SIGNED_GUEST_ENABLED:"false",SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"31"},secrets.slice(0,2)));
  assert.equal(result.ready,false);
  for(const reason of ["signed_guest_disabled","guest_signing_secret_missing","exa_attempt_budget_unconfigured"])assert.ok(result.blockers.includes(reason));
});
test("preflight rejects missing or duplicate binding metadata and unsafe unrelated changes",()=>{
  assert.throws(()=>inspectExaPublicReadiness({}));
  const duplicate=version();duplicate.resources.bindings.push(duplicate.resources.bindings[0]);assert.throws(()=>inspectExaPublicReadiness(duplicate));
  const result=inspectExaPublicReadiness(version({...vals,TAVILY_EXTRACT_DAILY_URL_LIMIT:"9",BOR_IMAGES_ENABLED:"true",BOR_BILLING_SHADOW_ENABLED:"true",BOR_GUEST_NETWORK_DAILY_SESSIONS:"1"}));
  assert.equal(result.ready,false);
  for(const reason of ["reader_preservation_unverified","unrelated_feature_active","guest_network_sessions_unconfigured"])assert.ok(result.blockers.includes(reason));
});
