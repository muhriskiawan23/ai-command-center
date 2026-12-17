// Private synthetic-only hosted acceptance probe. Never bind a production DB.
// No public endpoints, provider bindings, automatic retry or persistent scheduler
// authority. The operator must verify isolated QA binding and arm one short lease.
import app from '../src/index.js';
import {AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
const OWNER='qa-v2-cpu-owner',SCOPE='qa-v2-cpu-workspace';
const CHECK='SELECT generation,cursor_json,lease_id,lease_until FROM core_automation_tick_state WHERE id=1';
function ok(value,message){if(!value)throw Error(message);}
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
  const db=env.DB,run=env.QA_RUN_ID,now=Math.floor(Date.now()/1000);
  const p=(s,...args)=>db.prepare(s).bind(...args);
  const gate=await p('SELECT run_id,mode,expires_at,expected_generation FROM hosted_automation_v2_cpu_control WHERE id=1').first();
  if(!gate||gate.run_id!==run||gate.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||gate.expires_at<=now||gate.expires_at>now+900)return;
  // Require the historical terminal QA receipt; never reset or modify it.
  const proof=await db.batch([
   p("SELECT count(*) n FROM hosted_app_qa_control WHERE id=1 AND mode='passed' AND expires_at=0"),
   p('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()'),
   p('SELECT count(*) n FROM core_tasks'),
   p('SELECT count(*) n FROM core_automation_occurrences'),
   p('SELECT count(*) n FROM core_workspaces'),
   p('SELECT count(*) n FROM core_workspaces WHERE id=? AND user_id=?',SCOPE,OWNER),
   p('SELECT count(*) n FROM core_automation_schedules'),
   p('SELECT count(*) n FROM core_automation_schedules WHERE user_id=? AND workspace_id=? AND revoked=0 AND next_due<=? AND consent_version=1',OWNER,SCOPE,now),
   p('SELECT count(*) n FROM core_automation_consents'),
   p('SELECT count(*) n FROM core_automation_consents WHERE user_id=? AND workspace_id=? AND consent_version=1 AND issued_at<=? AND expires_at>?',OWNER,SCOPE,now,now+60),
   p(CHECK)
  ]);
  if(!proof.every(x=>x.success===true)||JSON.stringify(proof.slice(0,10).map(x=>x.results?.[0]?.n))!==JSON.stringify([1,0,0,0,1,1,32,32,3,3]))return;
  const before=proof[10].results?.[0];
  if(!before||before.generation!==gate.expected_generation||before.cursor_json!==null||before.lease_id!==null||before.lease_until!==null)return;
  const claim=await p("UPDATE hosted_automation_v2_cpu_control SET mode='running' WHERE id=1 AND run_id=? AND mode='armed' AND expires_at=? AND expires_at>unixepoch() AND expected_generation=?",run,gate.expires_at,before.generation).run();
  if(claim.success!==true||claim.meta?.changes!==1)return;
  let calls=0,statements=0;
  const bound={prepare(sql){const wrap=(s)=>({bind:(...a)=>wrap(s.bind(...a)),first:(...a)=>{calls++;statements++;return s.first(...a)},all:(...a)=>{calls++;statements++;return s.all(...a)},run:(...a)=>{calls++;statements++;return s.run(...a)},rawStatement:s});return wrap(db.prepare(sql));},batch(items){calls++;statements+=items.length;return db.batch(items.map(x=>x.rawStatement));}};
  try{
   const work=[];
   const profile={DB:bound,BOR_FREE_QUOTA_PROFILE:'free-quota-v1',BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:2,enabled:['BOR_CORE_AUTOMATIONS_ENABLED','BOR_CORE_AUTOMATION_TICK_ENABLED']})};
   await app.scheduled(event,profile,{waitUntil(promise){work.push(promise)}});
   ok(work.length===1,'tick_not_dispatched');
   const [result]=await Promise.all(work);
   ok(result?.status==='completed'&&result.created===3&&result.scanned===32&&result.blocked===29&&result.unconfirmed===0,'tick_result_invalid');
   const after=await db.batch([
    p('SELECT count(*) n FROM core_automation_occurrences WHERE user_id=? AND workspace_id=?',OWNER,SCOPE),
    p('SELECT count(*) n FROM core_task_journals WHERE user_id=? AND workspace_id=? AND revision=0',OWNER,SCOPE),
    p('SELECT count(*) n FROM core_task_events'),
    p(CHECK),
    p('PRAGMA foreign_key_check')
   ]);
   ok(after.every(x=>x.success===true)&&after[0].results[0].n===3&&after[1].results[0].n===3&&after[2].results[0].n===0&&after[3].results[0].generation===before.generation+1&&after[3].results[0].lease_id===null&&after[3].results[0].lease_until===null&&after[4].results.length===0,'tick_evidence_invalid');
   ok(calls<=33&&statements<=33,'tick_budget_invalid');
   const receipt=JSON.stringify({run,scanned:32,created:3,blocked:29,calls,statements,externalDispatch:false});
   const done=await p("UPDATE hosted_automation_v2_cpu_control SET mode='passed',expires_at=0,receipt=? WHERE id=1 AND run_id=? AND mode='running'",receipt,run).run();
   ok(done.success===true&&done.meta?.changes===1,'receipt_unconfirmed');
   console.log('hosted_automation_v2_cpu_pass',receipt);
  }catch(e){
   // Never retry an ambiguous invocation. Preserve evidence for manual recovery.
   await p("UPDATE hosted_automation_v2_cpu_control SET mode='failed',expires_at=0 WHERE id=1 AND run_id=? AND mode='running'",run).run();
   throw e;
  }
 }
};
