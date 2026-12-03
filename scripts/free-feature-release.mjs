import {assertExaPublicParity} from "./exa-public-release.mjs";

// Owner-approved candidate Free profile. No Guest entitlement changes.
export const FREE_FEATURE_PROFILE=Object.freeze({
  BOR_FREE_FEATURE_ISOLATION:"true",
  BOR_SEPARATE_MULTI_AGENT_QUOTA:"true",
  BOR_MULTI_AGENT_DAILY_LIMIT_USER:"10",
  BOR_SEPARATE_ATTACHMENT_QUOTA:"true",
  BOR_FILE_DAILY_LIMIT_USER:"5"
});
const fields=Object.keys(FREE_FEATURE_PROFILE);
const actions=["unchanged","enable","disable"];
function index(bindings){
  if(!Array.isArray(bindings)||!bindings.length)throw Error("Active binding metadata unavailable");
  const result=new Map();
  for(const b of bindings){
    if(typeof b?.name!=="string"||!b.name||typeof b.type!=="string"||result.has(b.name))throw Error("Invalid or duplicate binding metadata");
    result.set(b.name,b);
  }
  return result;
}
const val=(m,n)=>m.get(n)?.type==="plain_text"?m.get(n).text:undefined;
function state(m){
  if(!fields.some(n=>m.has(n)))return false;
  if(fields.some(n=>val(m,n)!==FREE_FEATURE_PROFILE[n]))throw Error("Free quota profile differs from reviewed profile");
  return true;
}
function prerequisites(m){
  if(val(m,"VISION_DAILY_LIMIT_USER")!=="8"||val(m,"VISION_DAILY_LIMIT_GLOBAL")!=="40"||
    val(m,"BOR_TEXT_LUNA_PRIMARY")!=="true"||!["0.10","0.15"].includes(val(m,"BOR_TEXT_AI_DAILY_USD_LIMIT"))||
    val(m,"BOR_IMAGES_ENABLED")!=="false"||val(m,"BOR_SIGNED_GUEST_ENABLED")!=="true"||
    val(m,"BOR_WEB_SEARCH_MODE")!=="tiered"||val(m,"BOR_WEB_SEARCH_KILL_SWITCH")!=="false"||
    val(m,"SEARCH_SHARED_BUDGET_ENABLED")!=="true"||
    (m.has("DAILY_LIMIT_USER")&&val(m,"DAILY_LIMIT_USER")!=="150"))
    throw Error("Free quota prerequisites not verified");
}
export function prepareFreeFeatureRelease(config,bindings,action="unchanged",exaAction="unchanged",smokeAction="unchanged"){
  if(!actions.includes(action))throw Error("Invalid Free quota action");
  const m=index(bindings),active=state(m);
  if(config?.name!=="ai-command-center"||!config.vars||fields.some(n=>Object.hasOwn(config.vars,n)))throw Error("Free quota baseline mismatch");
  if(action!=="unchanged"&&(exaAction!=="unchanged"||smokeAction!=="unchanged"))throw Error("Free quota changes require a standalone release");
  if(action==="enable"){
    if(active)throw Error("Free quotas already active");
    prerequisites(m);
  }
  if(action==="disable"&&!active)throw Error("Free quotas already inactive");
  const target=action==="unchanged"?active:action==="enable";
  const copy=JSON.parse(JSON.stringify(config));
  if(target)Object.assign(copy.vars,FREE_FEATURE_PROFILE);
  return copy;
}
export function assertFreeFeatureParity(active,candidate,action="unchanged",exaAction="unchanged",smokeAction="unchanged"){
  if(!actions.includes(action))throw Error("Invalid Free quota action");
  const a=index(active?.resources?.bindings),b=index(candidate?.resources?.bindings);
  const before=state(a),after=state(b);
  if(after!==(action==="unchanged"?before:action==="enable")||
    (action==="enable"&&before)||(action==="disable"&&!before))throw Error("Unexpected Free quota transition");
  if(action!=="unchanged"&&(exaAction!=="unchanged"||smokeAction!=="unchanged"))throw Error("Free quota changes require a standalone release");
  if(action==="enable"){prerequisites(a);prerequisites(b);}
  if(action==="unchanged")return assertExaPublicParity(active,candidate,exaAction,smokeAction);
  const strip=v=>({...v,resources:{...v.resources,bindings:v.resources.bindings.filter(x=>!fields.includes(x.name))}});
  assertExaPublicParity(strip(active),strip(candidate),exaAction,smokeAction);
  return {bindingCount:b.size};
}
