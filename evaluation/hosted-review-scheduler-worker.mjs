// Synthetic-only dedicated scheduler proof; invokes the actual production candidate entrypoint.
// Separate historical receipt; no public endpoint.
import worker,{REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';
const owner='qa-v2-cpu-owner',scope='qa-v2-cpu-workspace';
const table='hosted_review_scheduler_control';

export default {
 async fetch(){return new Response(null,{status:404});},
 async scheduled(controller,env){
  if(controller.cron!==REVIEW_SCHEDULER_CRON||typeof controller.noRetry!=='function')return;
  controller.noRetry();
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
   worker.scheduled(controller,{DB:db,BOR_REVIEW_SCHEDULER_PROFILE:'review-single-v1'},{waitUntil(p){if(pending)throw Error('unexpected_dispatch');pending=p;}});
   const r=await pending;
   if(r?.status!=='completed'||r.scanned!==30||r.created!==1||r.blocked!==29||r.replayed!==0||r.unconfirmed!==0)throw Error('single_tick_invalid');
   const receipt=JSON.stringify({run,scanned:30,created:1,blocked:29,externalDispatch:false,probe:'dedicated-review-scheduler'});
   const done=await db.prepare(`UPDATE ${table} SET mode='passed',expires_at=0,receipt=?
    WHERE id=1 AND run_id=? AND mode='running'
    AND (SELECT count(*) FROM core_tasks)=1
    AND (SELECT count(*) FROM core_automation_occurrences WHERE user_id=? AND workspace_id=?)=1
    AND (SELECT count(*) FROM core_task_journals WHERE user_id=? AND workspace_id=? AND revision=0)=1
    AND NOT EXISTS(SELECT 1 FROM core_task_events)
    AND EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=${table}.expected_generation+1 AND lease_id IS NULL AND lease_until IS NULL)
   `).bind(receipt,run,owner,scope,owner,scope).run();
   if(done.success!==true||done.meta?.changes!==1)throw Error('single_receipt_unconfirmed');
   console.log('hosted_review_scheduler_pass',receipt);
  }catch(e){
   await db.prepare(`UPDATE ${table} SET mode='failed',expires_at=0 WHERE id=1 AND run_id=? AND mode='running'`).bind(run).run();
   throw e;
  }
 }
};
