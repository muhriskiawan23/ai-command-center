// Synthetic-only comparison probe. Same production scheduler, no metering
// proxy, no repeated per-row preflight or postflight result serialization.
// Keep the previous hosted CPU receipt separate. No public endpoint.
import app from '../src/index.js';
import {AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
const owner='qa-v2-cpu-owner',scope='qa-v2-cpu-workspace';
const table='hosted_automation_v2_lean_control';
const profile=JSON.stringify({version:2,enabled:['BOR_CORE_AUTOMATIONS_ENABLED','BOR_CORE_AUTOMATION_TICK_ENABLED']});
export default {
 async fetch(){return new Response(null,{status:404});},
 async scheduled(controller,env){
  if(controller.cron!==AUTOMATION_REVIEW_CRON||typeof controller.noRetry!=='function')return;
  // Share one invocation-local retry guard with the nested app entrypoint.
  // Disable platform retries before any QA database work, even on rejected probes.
  let retryDisabled=false;
  const event={cron:controller.cron,scheduledTime:controller.scheduledTime,noRetry(){
   if(!retryDisabled){controller.noRetry();retryDisabled=true;}
  }};
  event.noRetry();
  if(Object.keys(env).sort().join(',')!=='DB,QA_RUN_ID'||!/^qa-v2-[a-f0-9]{24}$/.test(env.QA_RUN_ID))return;
  const db=env.DB,run=env.QA_RUN_ID;
  // One atomic, fail-closed claim includes the original scope, lease and
  // historical receipt guards. No row materialization into JavaScript.
  const claim=await db.prepare(`UPDATE ${table} SET mode='running'
   WHERE id=1 AND run_id=? AND mode='armed' AND receipt IS NULL
   AND expires_at>unixepoch() AND expires_at<=unixepoch()+900
   AND (SELECT count(*) FROM hosted_app_qa_control WHERE id=1 AND mode='passed' AND expires_at=0)=1
   AND NOT EXISTS(SELECT 1 FROM sessions WHERE expires_at>unixepoch())
   AND NOT EXISTS(SELECT 1 FROM core_tasks)
   AND NOT EXISTS(SELECT 1 FROM core_task_journals)
   AND NOT EXISTS(SELECT 1 FROM core_task_events)
   AND NOT EXISTS(SELECT 1 FROM core_automation_occurrences)
   AND (SELECT count(*) FROM core_workspaces)=1
   AND EXISTS(SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?)
   AND (SELECT count(*) FROM core_automation_schedules)=32
   AND (SELECT count(*) FROM core_automation_schedules WHERE user_id=? AND workspace_id=? AND revoked=0 AND next_due<=unixepoch() AND consent_version=1)=32
   AND (SELECT count(*) FROM core_automation_consents)=3
   AND (SELECT count(*) FROM core_automation_consents WHERE user_id=? AND workspace_id=? AND consent_version=1 AND issued_at<=unixepoch() AND expires_at>unixepoch()+60)=3
   AND EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=${table}.expected_generation AND cursor_json IS NULL AND lease_id IS NULL AND lease_until IS NULL)
  `).bind(run,owner,scope,owner,scope,owner,scope).run();
  if(claim.success!==true||claim.meta?.changes!==1)return;
  try{
   let pending;
   // Native D1 binding, unmodified compact v2 app scheduled entrypoint.
   await app.scheduled(event,{DB:db,BOR_FREE_QUOTA_PROFILE:'free-quota-v1',BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_RELEASE_CONFIG:profile},{waitUntil(p){if(pending)throw Error('unexpected_dispatch');pending=p;}});
   const r=await pending;
   if(r?.status!=='completed'||r.scanned!==32||r.created!==3||r.blocked!==29||r.replayed!==0||r.unconfirmed!==0)throw Error('lean_tick_invalid');
   const receipt=JSON.stringify({run,scanned:32,created:3,blocked:29,externalDispatch:false,probe:'lean'});
   const done=await db.prepare(`UPDATE ${table} SET mode='passed',expires_at=0,receipt=?
    WHERE id=1 AND run_id=? AND mode='running'
    AND (SELECT count(*) FROM core_tasks)=3
    AND (SELECT count(*) FROM core_automation_occurrences WHERE user_id=? AND workspace_id=?)=3
    AND (SELECT count(*) FROM core_task_journals WHERE user_id=? AND workspace_id=? AND revision=0)=3
    AND NOT EXISTS(SELECT 1 FROM core_task_events)
    AND EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=${table}.expected_generation+1 AND lease_id IS NULL AND lease_until IS NULL)
   `).bind(receipt,run,owner,scope,owner,scope).run();
   if(done.success!==true||done.meta?.changes!==1)throw Error('lean_receipt_unconfirmed');
   console.log('hosted_automation_v2_lean_pass',receipt);
  }catch(e){
   await db.prepare(`UPDATE ${table} SET mode='failed',expires_at=0 WHERE id=1 AND run_id=? AND mode='running'`).bind(run).run();
   throw e;
  }
 }
};
