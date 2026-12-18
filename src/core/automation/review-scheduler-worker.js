// Dedicated internal Worker candidate. No HTTP API, provider credentials, or external dispatch.
// Deployment must pin the correct D1 binding and keep the main app's cron disabled.
// Do not register a cron or set the enable flag until separate hosted evidence and approval.
import {runD1AutomationCheckpoint} from './core-d1-automation-checkpoint.js';
export const REVIEW_SCHEDULER_CRON='7,17,27,37,47,57 * * * *';
export default {
 async fetch(){return new Response(null,{status:404});},
 scheduled(event,env,ctx){
  if(event?.cron!==REVIEW_SCHEDULER_CRON||typeof event.noRetry!=='function')return;
  event.noRetry();
  // Closed binding surface, exact versioned enable latch; never inherit app secrets.
  if(Object.keys(env).sort().join(',')!=='BOR_REVIEW_SCHEDULER_PROFILE,DB')return;
  const profile=env.BOR_REVIEW_SCHEDULER_PROFILE;
  const budget=profile==='review-single-v1'?'single':profile==='review-single-scan8-v1'?'reviewScan8':profile==='review-single-scan8-lean-experiment'?'reviewScan8Lean':profile==='review-single-retention-cursor-v1'?'single':null;
  if(budget===null)return;
  const runtimeEnv={DB:env.DB,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true'};
  if(profile==='review-single-retention-cursor-v1')runtimeEnv.BOR_CORE_AUTOMATION_RETENTION_ENABLED='cursor-v1';
  ctx.waitUntil(runD1AutomationCheckpoint(runtimeEnv,{budget}));
 }
};
