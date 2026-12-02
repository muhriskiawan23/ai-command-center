// Read-only activation preflight. Input must be authenticated active-version
// metadata. Never log values of credentials or change bindings here.
export function inspectExaPublicReadiness(version) {
  const rows=version?.resources?.bindings;
  if(!Array.isArray(rows)||rows.length===0)throw Error("Active Worker binding metadata required");
  const map=new Map();
  for(const b of rows){
    if(!b?.name||!b?.type||map.has(b.name))throw Error("Invalid or duplicate binding metadata");
    map.set(b.name,b);
  }
  const text=name=>map.get(name)?.type==="plain_text"?map.get(name).text:undefined;
  const secret=name=>map.get(name)?.type==="secret_text";
  const integer=(name,min,max)=>{
    const value=text(name);
    return typeof value==="string"&&/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)>=min&&Number(value)<=max;
  };
  const blockers=[];
  const check=(ok,reason)=>{if(!ok)blockers.push(reason);};
  check(secret("EXA_API_KEY"),"exa_secret_missing");
  check(secret("TAVILY_API_KEY"),"tavily_secret_missing");
  check(text("SEARCH_SHARED_BUDGET_ENABLED")==="true","shared_budget_disabled");
  check(text("BOR_WEB_SEARCH_KILL_SWITCH")==="false","kill_switch_not_verified");
  check(text("BOR_SIGNED_GUEST_ENABLED")==="true","signed_guest_disabled");
  check(secret("BOR_GUEST_SESSION_SECRET"),"guest_signing_secret_missing");
  check(integer("BOR_GUEST_NETWORK_DAILY_SESSIONS",2,1000),"guest_network_sessions_unconfigured");
  check(integer("BOR_GUEST_NETWORK_DAILY_UNITS",2,10000),"guest_network_units_unconfigured");
  check(integer("SEARCH_DAILY_ATTEMPT_LIMIT_EXA",6,30),"exa_attempt_budget_unconfigured");
  check(integer("SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY",2,10000),"tavily_attempt_budget_unconfigured");
  check(text("BOR_SEPARATE_WEB_SEARCH_QUOTA")==="true","separate_search_quota_disabled");
  check(integer("BOR_SEARCH_TURN_DAILY_LIMIT_GUEST",1,3),"guest_search_turn_limit_unconfigured");
  check(integer("BOR_SEARCH_TURN_DAILY_LIMIT_USER",3,10),"free_search_turn_limit_unconfigured");
  check(text("URL_READER_ENABLED")==="true"&&text("URL_READER_PROVIDER")==="tavily"&&integer("TAVILY_EXTRACT_DAILY_URL_LIMIT",1,8),"reader_preservation_unverified");
  check(text("BOR_TEXT_LUNA_PRIMARY")==="true","luna_primary_unverified");
  check(text("BOR_IMAGES_ENABLED")==="false"&&text("BOR_BILLING_SHADOW_ENABLED")!=="true","unrelated_feature_active");
  return {ready:blockers.length===0,blockers};
}
