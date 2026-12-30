import {createDokuProductionRuntime,dokuProductionRequested} from '../doku-production-runtime.js';
import {createDokuStagingRuntime} from '../doku-staging-runtime.js';
// Registered-account trial is separate from paid DOKU entitlements.
// Keep the existing owner canary compatible and never infer a paid plan.
export function automationOwner(env) {
  const owner=env.BOR_AI_JOBS_OWNER_ID;
  return env.BOR_AI_JOBS_RUNTIME_MODE==='owner_canary_v1' &&
    typeof owner==='string' && /^\d{6,255}$/.test(owner) &&
    owner===env.BOR_FEEDBACK_REPORT_OWNER_ID ? owner : null;
}
export const REGISTERED_TRIAL_MODE = 'registered_trial_v1';
export function accountAutomationAllowed(userId,env) {
  return typeof userId==='string' && userId.length>0 && userId.length<=255 &&
    (env.BOR_AI_JOBS_RUNTIME_MODE===REGISTERED_TRIAL_MODE || userId===automationOwner(env));
}
// The optional resolver must come from the server-side verified DOKU ledger, never request data.
export async function resolveAiJobsPlan(owner,env,{resolveDokuPlan}={}) {
  if(!accountAutomationAllowed(owner,env)||!env.DB?.prepare)return null;
  const user=await env.DB.prepare('SELECT id FROM users WHERE id=?').bind(owner).first();
  if(user?.id!==owner)return null;
  if(env.BOR_AI_JOBS_RUNTIME_MODE!==REGISTERED_TRIAL_MODE)return 'owner_pilot';
  if(resolveDokuPlan!==undefined){
    if(typeof resolveDokuPlan!=='function')throw Error('invalid_doku_plan_resolver');
    const paid=await resolveDokuPlan(owner);
    if(['basic','pro'].includes(paid))return paid;
    if(paid!==null)throw Error('invalid_doku_plan');
  }
  return 'registered_trial';
}

// One server-side entitlement source for config, HTTP, cron and provider dispatch.
export async function resolveAccountAiJobsPlan(owner,env) {
  if(dokuProductionRequested(env)){
    const runtime=await createDokuProductionRuntime(env);
    if(!runtime)throw Error('doku_automation_plan_unavailable');
    return resolveAiJobsPlan(owner,env,{resolveDokuPlan:runtime.resolveAutomationPlan});
  }
  if(env.BOR_DOKU_STAGE==='isolated-staging'){
    const stage=createDokuStagingRuntime(env);
    if(!stage)throw Error('doku_automation_plan_unavailable');
    return resolveAiJobsPlan(owner,env,{resolveDokuPlan:stage.resolveAutomationPlan});
  }
  // Without explicitly attested DOKU runtime, preserve the registered Free trial.
  return resolveAiJobsPlan(owner,env);
}

// Pack the explicit owner canary into one nonsecret binding to preserve the
// existing account's binding headroom. Mixed/raw overrides fail closed.
export async function resolveOwnerAutomationEnv(env) {
 const name='BOR_AI_JOBS_OWNER_CONFIG';
 if(!(name in env))return env;
 const rawKeys=['BOR_AI_JOBS_API_ENABLED','BOR_AI_JOBS_ENABLED','BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED','BOR_AI_JOBS_RUNTIME_MODE','BOR_AI_JOBS_OWNER_ID','BOR_AI_JOBS_DAILY_USD_LIMIT','BOR_AI_JOBS_OWNER_SEARCH_ENABLED'];
 const off={...env,BOR_AI_JOBS_API_ENABLED:'false',BOR_AI_JOBS_ENABLED:'false',BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED:'false'};
 try{
  if(rawKeys.some(k=>k in env)||'BOR_AI_JOBS_PROPOSAL_SECRET' in env||typeof env[name]!=='string'||env[name].length>512)return off;
  const c=JSON.parse(env[name]);
  if(!c||Object.keys(c).length!==4||![1,2].includes(c.version)||c.ownerId!==env.BOR_FEEDBACK_REPORT_OWNER_ID||
     typeof c.ownerId!=='string'||!/^\d{6,255}$/.test(c.ownerId)||c.dailyUsd!=='0.10'||typeof c.search!=='boolean')return off;
  // Derive an independent signing key; never expose or reuse the root directly.
  // Rotation invalidates only pending confirmations, never persisted jobs.
  const root=env.BOR_GUEST_SESSION_SECRET;
  if(typeof root!=='string'||root.length<32)return off;
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(root),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const derived=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode('bor:owner-automation:proposal-key:v1')))].map(b=>b.toString(16).padStart(2,'0')).join('');
  return {...env,BOR_AI_JOBS_PROPOSAL_SECRET:derived,BOR_AI_JOBS_API_ENABLED:'true',BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_ACCOUNT_RUNTIME_ENABLED:'true',
   BOR_AI_JOBS_RUNTIME_MODE:c.version===2?REGISTERED_TRIAL_MODE:'owner_canary_v1',BOR_AI_JOBS_OWNER_ID:c.ownerId,BOR_AI_JOBS_DAILY_USD_LIMIT:c.dailyUsd,
   BOR_AI_JOBS_OWNER_SEARCH_ENABLED:c.search?'true':'false'};
 }catch{return off;}
}
