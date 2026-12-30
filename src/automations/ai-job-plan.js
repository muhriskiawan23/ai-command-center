// Temporary production owner-only canary, not a paid entitlement.
// Paid Basic/Pro must be resolved from the DOKU subscription ledger after its
// independently gated release. No assumed Basic and no legacy gateway lookup.
export function automationOwner(env) {
  const owner=env.BOR_AI_JOBS_OWNER_ID;
  return env.BOR_AI_JOBS_RUNTIME_MODE==='owner_canary_v1' &&
    typeof owner==='string' && /^\d{6,255}$/.test(owner) &&
    owner===env.BOR_FEEDBACK_REPORT_OWNER_ID ? owner : null;
}
export async function resolveAiJobsPlan(owner,env) {
  if(!owner||owner!==automationOwner(env)||!env.DB?.prepare)return null;
  const user=await env.DB.prepare('SELECT id FROM users WHERE id=?').bind(owner).first();
  return user?.id===owner?'owner_pilot':null;
}

// Pack the explicit owner canary into one nonsecret binding to preserve the
// existing account's binding headroom. Mixed/raw overrides fail closed.
export function resolveOwnerAutomationEnv(env) {
 const name='BOR_AI_JOBS_OWNER_CONFIG';
 if(!(name in env))return env;
 const rawKeys=['BOR_AI_JOBS_API_ENABLED','BOR_AI_JOBS_ENABLED','BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED','BOR_AI_JOBS_RUNTIME_MODE','BOR_AI_JOBS_OWNER_ID','BOR_AI_JOBS_DAILY_USD_LIMIT','BOR_AI_JOBS_OWNER_SEARCH_ENABLED'];
 const off={...env,BOR_AI_JOBS_API_ENABLED:'false',BOR_AI_JOBS_ENABLED:'false',BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED:'false'};
 try{
  if(rawKeys.some(k=>k in env)||typeof env[name]!=='string'||env[name].length>512)return off;
  const c=JSON.parse(env[name]);
  if(!c||Object.keys(c).length!==4||c.version!==1||c.ownerId!==env.BOR_FEEDBACK_REPORT_OWNER_ID||
     typeof c.ownerId!=='string'||!/^\d{6,255}$/.test(c.ownerId)||c.dailyUsd!=='0.10'||typeof c.search!=='boolean')return off;
  return {...env,BOR_AI_JOBS_API_ENABLED:'true',BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED:'true',
   BOR_AI_JOBS_RUNTIME_MODE:'owner_canary_v1',BOR_AI_JOBS_OWNER_ID:c.ownerId,BOR_AI_JOBS_DAILY_USD_LIMIT:c.dailyUsd,
   BOR_AI_JOBS_OWNER_SEARCH_ENABLED:c.search?'true':'false'};
 }catch{return off;}
}
