// Validation-branch only. Never merge this endpoint or its QA assets into a release.
// Executes the real checkpoint and tick on a single explicitly consented synthetic schedule.
import {createAutomationSessionResolver,createAutomationSessionWriteBoundary} from './automation-session.js';
import {runD1AutomationCheckpoint} from './automation/core-d1-automation-checkpoint.js';
const host='https://v3-staging.getborai.com',path='/api/core/automations/qa-scheduler';
const workspace='synthetic-v14-journal',schedule='synthetic-scheduler-qa';
const cap=40;
const json=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const safeEnv=env=>env.BOR_CORE_AUTOMATIONS_ENABLED==='true'&&env.BOR_CORE_AUTOMATION_TICK_ENABLED==='false'&&env.BOR_CORE_AUTOMATION_RETENTION_ENABLED==='false'&&env.BOR_CORE_RECOVERY_PILOT_ENABLED==='false'&&env.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='false'&&env.BOR_GITHUB_CHAT_TOOLS_ENABLED==='false'&&env.BOR_WEB_SEARCH_MODE==='off'&&env.BOR_WEB_SEARCH_KILL_SWITCH==='true'&&['BOR_TEXT_AI_DAILY_USD_LIMIT','BOR_TEXT_BACKUP_DAILY_USD_LIMIT','BOR_PLUGIN_TOOL_DAILY_USD_LIMIT','BOR_WEB_SEARCH_DAILY_MICRO_USD'].every(k=>env[k]==='0')&&!env.AI;
const scopeProof=`EXISTS (
 SELECT 1 FROM core_automation_schedules s
 JOIN core_workspaces w ON w.user_id=s.user_id AND w.id=s.workspace_id
 JOIN core_automation_consents c USING(user_id,workspace_id,schedule_id,consent_version)
 JOIN core_automation_consent_proposals p ON p.consent_ref=s.consent_ref
 JOIN core_automation_consent_receipts r ON r.consent_ref=s.consent_ref
 WHERE s.user_id=? AND s.workspace_id=? AND s.schedule_id=?
 AND w.title='[SYNTHETIC QA] Journal' AND s.consent_version=? AND s.consent_ref=? AND s.consent_version IN (1,2) AND s.revoked=0 AND s.interval_seconds=60
 AND c.consent_ref=s.consent_ref AND c.interval_seconds=s.interval_seconds
 AND (EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation>0) OR s.next_due=c.first_due)
 AND c.first_due<=unixepoch() AND c.issued_at<=unixepoch() AND c.expires_at>unixepoch()
 AND p.user_id=s.user_id AND r.user_id=s.user_id AND p.workspace_id=s.workspace_id AND r.workspace_id=s.workspace_id
 AND p.intent_digest=r.intent_digest AND p.confirmed_at=r.consumed_at AND p.confirmed_at>=p.issued_at AND p.confirmed_at<p.expires_at
 AND r.consumed_at>=r.issued_at AND r.consumed_at<r.expires_at
) AND NOT EXISTS (SELECT 1 FROM core_automation_schedules WHERE revoked=0 AND NOT(user_id=? AND workspace_id=? AND schedule_id=?))
 AND NOT EXISTS (SELECT 1 FROM core_automation_occurrences WHERE user_id=? AND workspace_id=? AND schedule_id=? AND consent_version<>?)
 AND EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation BETWEEN 0 AND 2)`;
function budgetDb(db){
 let used=0;const spend=n=>{if(used+n>cap)throw Error('pilot_d1_cap');used+=n;};
 return {get used(){return used;},prepare(sql){const wrap=inner=>({inner,bind(...args){return wrap(inner.bind(...args));},async first(...args){spend(1);return inner.first(...args);},async all(){spend(1);return inner.all();}});return wrap(db.prepare(sql));},async batch(items){spend(items.length);return db.batch(items.map(x=>x.inner));}};
}
export async function handleHostedSchedulerQa(request,env){
 const u=new URL(request.url);
 if(u.origin!==host||u.pathname!==path||!safeEnv(env))return json(404,{error:'Endpoint belum tersedia.'});
 if(request.method!=='POST')return json(405,{error:'Metode tidak didukung.'});
 if(u.search||request.headers.get('Origin')!==host||request.headers.get('X-BOR-QA')!=='scheduler-v1'||!['', '0'].includes(request.headers.get('Content-Length')||'')||request.headers.has('Content-Type'))return json(400,{error:'Request tidak valid.'});
 let db;
 try{
  if(typeof env.DB?.batch!=='function'||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('qa_unavailable');
  db=budgetDb(env.DB);
  const principal=await createAutomationSessionResolver(db)(request);
  if(!principal)return json(401,{error:'Masuk untuk menguji scheduler.'});
  const rate=await env.CHAT_LIMITER.limit({key:'core-scheduler-qa:'+principal.subjectId});
  if(rate?.success!==true)return json(429,{error:'Terlalu banyak permintaan.'});
  const keys=[principal.subjectId,workspace,schedule];
  const admitted=await db.prepare('SELECT consent_version,consent_ref FROM core_automation_schedules WHERE user_id=? AND workspace_id=? AND schedule_id=? AND revoked=0').bind(...keys).first();
  if(![1,2].includes(admitted?.consent_version)||typeof admitted.consent_ref!=='string')return json(409,{error:'Fixture belum siap.'});
  const args=[...keys,admitted.consent_version,admitted.consent_ref,...keys,...keys,admitted.consent_version];
  const ready=await db.prepare(`SELECT generation,lease_id,cursor_json,CASE WHEN ${scopeProof} THEN 1 ELSE 0 END AS scoped,
   (SELECT count(*) FROM core_automation_occurrences WHERE user_id=? AND workspace_id=? AND schedule_id=? AND consent_version=?) AS occurrences
   FROM core_automation_tick_state WHERE id=1`).bind(...args,...keys,admitted.consent_version).first();
  if(ready?.scoped===1&&ready.generation===2&&ready.lease_id===null&&ready.cursor_json===null&&ready.occurrences===1)return json(409,{error:'Batas pilot tercapai.',code:'qa_generation_limit',generation:2,consentVersion:admitted.consent_version,d1Statements:db.used,limit:cap});
  if(ready?.scoped!==1||![0,1].includes(ready.generation)||ready.lease_id!==null||ready.cursor_json!==null||ready.occurrences!==ready.generation)return json(409,{error:'Fixture belum siap.'});
  const fence=()=>db.prepare(`SELECT json(CASE WHEN ${scopeProof} AND EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation BETWEEN ? AND ?) THEN 'null' ELSE 'scheduler QA scope changed' END)`).bind(...args,ready.generation,ready.generation+1);
  const scoped={prepare:sql=>db.prepare(sql),async batch(items){
   // Every checkpoint, enqueue and release batch independently revalidates the same session,
   // the exact sole active synthetic schedule, and the persistent two-generation limit.
   const withSession=createAutomationSessionWriteBoundary(db,{expectedPrincipal:principal});
   const rows=await withSession(request,(_p,d)=>d.batch([fence(),...items,fence()]));
   if(!rows)throw Error('qa_session_changed');return rows.slice(1,-1);
  }};
  const result=await runD1AutomationCheckpoint({DB:scoped,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'true',BOR_CORE_AUTOMATION_RETENTION_ENABLED:'false'});
  const after=await db.prepare('SELECT generation,lease_id FROM core_automation_tick_state WHERE id=1').bind().first();
  if(result?.status!=='completed'||result.unconfirmed!==0||result.created!==(ready.generation===0?1:0)||after?.generation!==ready.generation+1||after.lease_id!==null)return json(409,{error:'Scheduler QA belum terkonfirmasi.',d1Statements:db.used});
  return json(200,{version:1,result,generation:after.generation,consentVersion:admitted.consent_version,d1Statements:db.used,limit:cap});
 }catch{return json(503,{error:'Scheduler QA belum tersedia.',d1Statements:db?.used??0});}
}
