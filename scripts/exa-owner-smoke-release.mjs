import { assertRoutineBindingParity } from "./routine-release-binding-parity.mjs";
const FLAG="BOR_EXA_OWNER_SMOKE_ENABLED";
const bindingsOf=v=>v?.resources?.bindings;
function activeFlag(bindings) {
  if(!Array.isArray(bindings))throw Error("Exa smoke active bindings missing");
  const rows=bindings.filter(x=>x.name===FLAG);
  if(rows.length>1||rows.some(x=>x.type!=="plain_text"||x.text!=="true"))throw Error("Invalid Exa smoke binding");
  return rows.length===1;
}
export function prepareExaOwnerSmoke(config,bindings,action="unchanged") {
  if(!["unchanged","enable","disable"].includes(action))throw Error("Invalid Exa smoke action");
  const active=activeFlag(bindings);
  if(config?.name!=="ai-command-center"||!config.vars||Object.hasOwn(config.vars,FLAG))throw Error("Invalid Exa smoke release baseline");
  const target=action==="unchanged"?active:action==="enable";
  if(target) {
    const v=n=>{const b=bindings.filter(x=>x.name===n);return b.length===1&&b[0].type==="plain_text"?b[0].text:undefined;};
    if(v("BOR_WEB_SEARCH_MODE")!=="v2"||v("BOR_WEB_SEARCH_KILL_SWITCH")!=="false"||
       v("BOR_WEB_SEARCH_PUBLIC_ENABLED")==="true"||v("BOR_TIERED_SEARCH_ENABLED")==="true"||
       v("SEARCH_SHARED_BUDGET_ENABLED")!=="true"||!v("BOR_FEEDBACK_REPORT_OWNER_ID")||
       v("BOR_WEB_SEARCH_PILOT_USER_IDS")?.trim()!==v("BOR_FEEDBACK_REPORT_OWNER_ID")||
       bindings.filter(x=>x.name==="EXA_API_KEY"&&x.type==="secret_text").length!==1)
      throw Error("Exa smoke requires existing single owner pilot and metered Exa credential");
  }
  const copy=JSON.parse(JSON.stringify(config));
  if(target)copy.vars[FLAG]="true";
  return copy;
}
export function assertExaOwnerSmokeParity(active,candidate,action="unchanged"){
  if(!["unchanged","enable","disable"].includes(action))throw Error("Invalid Exa smoke action");
  const before=activeFlag(bindingsOf(active)),after=activeFlag(bindingsOf(candidate));
  if(after!==(action==="unchanged"?before:action==="enable"))throw Error("Exa smoke flag mismatch");
  const strip=v=>({...v,resources:{...v.resources,bindings:bindingsOf(v).filter(x=>x.name!==FLAG)}});
  const result=assertRoutineBindingParity(strip(active),strip(candidate));
  return {bindingCount:result.bindingCount+(after?1:0)};
}
