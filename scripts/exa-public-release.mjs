import { assertExaOwnerSmokeParity } from "./exa-owner-smoke-release.mjs";

// Only this exact reviewed rollout profile may differ from the active bindings.
// The budget is shared across all users; no guarantee of unlimited provider capacity.
export const EXA_PUBLIC_PROFILE=Object.freeze({
  BOR_TIERED_SEARCH_ENABLED:"true",
  BOR_EXA_SEARCH_ENABLED:"true",
  BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",
  BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:"1",
  BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10",
  SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"30",
  BOR_SIGNED_GUEST_ENABLED:"true",
  BOR_GUEST_NETWORK_DAILY_SESSIONS:"10",
  BOR_GUEST_NETWORK_DAILY_UNITS:"150"
});
const MODE="BOR_WEB_SEARCH_MODE",SECRET="BOR_GUEST_SESSION_SECRET",SMOKE="BOR_EXA_OWNER_SMOKE_ENABLED";
const fields=Object.keys(EXA_PUBLIC_PROFILE);
const actions=["unchanged","enable","disable"];
function index(bindings){
  if(!Array.isArray(bindings)||!bindings.length)throw Error("Active binding metadata unavailable");
  const m=new Map();
  for(const b of bindings){
    if(typeof b?.name!=="string"||!b.name||typeof b.type!=="string"||m.has(b.name))throw Error("Invalid or duplicate binding");
    m.set(b.name,b);
  }
  return m;
}
const val=(m,n)=>m.get(n)?.type==="plain_text"?m.get(n).text:undefined;
const secret=(m,n)=>m.get(n)?.type==="secret_text";
function state(m){
  const mode=val(m,MODE);
  if(m.has(SECRET)&&!secret(m,SECRET))throw Error("Invalid Guest signing secret binding");
  if(mode==="tiered"){
    for(const n of fields)if(val(m,n)!==EXA_PUBLIC_PROFILE[n])throw Error("Active tiered profile differs from reviewed profile");
    if(!secret(m,SECRET)||m.has(SMOKE))throw Error("Tiered state must have signed Guest and no owner diagnostic");
    return true;
  }
  if(mode!=="v2"||fields.some(n=>m.has(n)))throw Error("Unsupported active public rollout baseline");
  return false;
}
function prerequisite(m){
  if(!secret(m,"EXA_API_KEY")||!secret(m,"TAVILY_API_KEY")||
     val(m,"SEARCH_SHARED_BUDGET_ENABLED")!=="true"||
     val(m,"SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY")!=="12"||
     val(m,"BOR_WEB_SEARCH_KILL_SWITCH")!=="false"||
     val(m,"BOR_WEB_SEARCH_PUBLIC_ENABLED")==="true"||
     val(m,"URL_READER_ENABLED")!=="true"||
     val(m,"URL_READER_PROVIDER")!=="tavily"||
     !/^[1-8]$/.test(val(m,"TAVILY_EXTRACT_DAILY_URL_LIMIT")||"")||
     val(m,"BOR_TEXT_LUNA_PRIMARY")!=="true"||
     val(m,"BOR_IMAGES_ENABLED")!=="false"||
     val(m,"BOR_BILLING_SHADOW_ENABLED")==="true")
    throw Error("Public rollout prerequisites not verified; do not promote");
}
export function prepareExaPublicRelease(config,bindings,action="unchanged",smokeAction="unchanged",confirmation=""){
  if(!actions.includes(action)||!["unchanged","enable","disable"].includes(smokeAction))throw Error("Invalid public rollout action");
  if(confirmation!==(action==="enable"?"CONFIRM_BOR_AI_EXA_PUBLIC_RELEASE":action==="disable"?"CONFIRM_BOR_AI_EXA_PUBLIC_ROLLBACK":""))throw Error("Explicit public rollout confirmation required");
  const m=index(bindings),active=state(m);
  if(config?.name!=="ai-command-center"||!config.vars||config.vars[MODE]!==val(m,MODE)||fields.some(n=>Object.hasOwn(config.vars,n)))throw Error("Public rollout baseline mismatch");
  if(action==="enable"&&(active||smokeAction!=="disable"))throw Error("Enable from v2 with explicit owner diagnostic disable");
  if(action==="disable"&&(!active||smokeAction!=="unchanged"))throw Error("Disable only an active tiered rollout");
  const target=action==="unchanged"?active:action==="enable";
  if(target||action!=="unchanged")prerequisite(m);
  if(target&&Object.hasOwn(config.vars,SMOKE))throw Error("Owner diagnostic cannot coexist with public rollout");
  const copy=JSON.parse(JSON.stringify(config));
  copy.vars[MODE]=target?"tiered":"v2";
  if(target)Object.assign(copy.vars,EXA_PUBLIC_PROFILE);
  return {config:copy,signedGuest:target,uploadGuestSecret:action==="enable"&&!secret(m,SECRET)};
}
export function assertExaPublicParity(active,candidate,action="unchanged",smokeAction="unchanged"){
  if(!actions.includes(action))throw Error("Invalid public rollout action");
  const a=index(active?.resources?.bindings),b=index(candidate?.resources?.bindings);
  const before=state(a),after=state(b);
  if(after!==(action==="unchanged"?before:action==="enable")||
     (action==="enable"&&(before||smokeAction!=="disable"))||
     (action==="disable"&&(!before||smokeAction!=="unchanged")))throw Error("Unexpected public rollout transition");
  if(before||after||action!=="unchanged")prerequisite(a);
  if(after)prerequisite(b);
  if(action==="enable"&&!secret(b,SECRET))throw Error("Guest secret missing from candidate");
  // Never remove/rotate the existing signing key as part of the rollout.
  const addedSecret=action==="enable"&&!a.has(SECRET);
  if(!addedSecret&&a.has(SECRET)!==b.has(SECRET))throw Error("Unexpected Guest secret binding change");
  const normalize=(v,stripSecret)=>({...v,resources:{...v.resources,bindings:v.resources.bindings
    .filter(x=>!fields.includes(x.name)&&!(stripSecret&&x.name===SECRET))
    .map(x=>x.name===MODE?{...x,text:"v2"}:x)}});
  if(action==="unchanged")return assertExaOwnerSmokeParity(active,candidate,smokeAction);
  assertExaOwnerSmokeParity(normalize(active,false),normalize(candidate,addedSecret),smokeAction);
  return {bindingCount:b.size};
}
