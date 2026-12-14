// Read-only shared Tasks projection. Source-specific tables remain authoritative.
// Research entries represent saved evidence only, not provider execution success.
import { json } from '../http.js';
import { readTaskJournalSummary } from './task-journal-read.js';
const statuses = Object.freeze({queued:'pending',processing:'running',completed:'succeeded',failed:'failed'});
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const seconds = value => Number.isSafeInteger(value) && value >= 0;
export async function listStudioTasks(db, ownerId, now) {
  if (!id(ownerId) || !seconds(now)) throw new TypeError('invalid_task_read_scope');
  const result = await db.prepare("SELECT id, status, error_code, created_at, updated_at, expires_at FROM image_jobs WHERE user_id=? AND status!='expired' AND (status!='completed' OR expires_at>?) ORDER BY created_at DESC, id DESC LIMIT 50").bind(ownerId,now).all();
  if (result?.success!==true || !Array.isArray(result.results) || result.results.length>50) throw Error('invalid_task_rows');
  return Object.freeze(result.results.map(row=>{
    if (!row || !id(row.id) || !Object.hasOwn(statuses,row.status) || !seconds(row.created_at) || !seconds(row.updated_at) || !seconds(row.expires_at) || row.updated_at<row.created_at || (row.status==='completed' && row.expires_at<=now)) throw Error('invalid_task_row');
    return Object.freeze({id:row.id,capability:'studio',kind:'image',
      status:row.error_code==='image_provider_billing_unverified'?'reconciliation_required':statuses[row.status],
      createdAt:row.created_at,updatedAt:row.updated_at});
  }));
}
export async function listSavedResearchTasks(db, ownerId, includeDetail = false) {
  if(!id(ownerId)) throw new TypeError('invalid_task_read_scope');
  const result=await db.prepare(`SELECT h.producer_task_id AS id,h.workspace_id,m.created_at FROM core_chat_research h
    JOIN messages m ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id AND m.role='assistant'
    JOIN core_artifact_versions v ON v.user_id=h.user_id AND v.workspace_id=h.workspace_id AND v.artifact_id=h.artifact_id AND v.version=1 AND v.digest=h.digest AND v.producer_task_id=h.producer_task_id
    JOIN core_research_evidence e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.artifact_id=v.artifact_id AND e.version=v.version
    WHERE h.user_id=? ORDER BY m.created_at DESC,h.producer_task_id DESC LIMIT 50`).bind(ownerId).all();
  if(result?.success!==true||!Array.isArray(result.results)||result.results.length>50)throw Error('invalid_task_rows');
  return Object.freeze(result.results.map(row=>{
    if(!id(row?.id)||!seconds(row.created_at))throw Error('invalid_task_row');
    if(includeDetail===true&&!id(row.workspace_id))throw Error('invalid_task_row');
    return Object.freeze({id:row.id,capability:'research',kind:'saved_evidence',status:'succeeded',createdAt:row.created_at,updatedAt:row.created_at,
      ...(includeDetail===true?{workspaceId:row.workspace_id}:{})});
  }));
}
// Opt-in shared journal projection, not an execution capability. Bound the
// number of per-task replays. Saved Research uses its own projection; only
// untouched chat Studio placeholders are hidden, not recorded inspections.
const JOURNAL_LIST_LIMIT = 8;
const sessionRevoked=Symbol('core_tasks_session_revoked');
export async function listJournalTasks(db, ownerId, checkpoint=async()=>{}) {
  if (!id(ownerId)) throw new TypeError('invalid_task_read_scope');
  const result = await db.prepare(`SELECT t.id,t.workspace_id,t.created_at FROM core_tasks t
    JOIN core_task_journals j ON j.user_id=t.user_id AND j.workspace_id=t.workspace_id AND j.task_id=t.id
    WHERE t.user_id=? AND NOT EXISTS (SELECT 1 FROM core_chat_research h
      WHERE h.user_id=t.user_id AND h.workspace_id=t.workspace_id
        AND (h.producer_task_id=t.id OR (h.studio_task_id=t.id AND j.revision=0)))
    ORDER BY t.created_at DESC,t.id DESC LIMIT 9`).bind(ownerId).all();
  if (result?.success!==true || !Array.isArray(result.results) || result.results.length>JOURNAL_LIST_LIMIT+1) throw Error('invalid_task_rows');
  const tasks=[];
  // Bound work after a revoked session without adding a DB auth lookup for every replay.
  for (const [i,row] of result.results.slice(0,JOURNAL_LIST_LIMIT).entries()) {
    if(i%4===0)await checkpoint();
    if (!id(row?.id)||!id(row.workspace_id)||!seconds(row.created_at)) throw Error('invalid_task_row');
    const summary=await readTaskJournalSummary(db,{userId:ownerId,workspaceId:row.workspace_id,taskId:row.id});
    if (!summary) continue; // deleted between index and scoped read
    const capabilities=Object.freeze([...new Set(summary.steps.map(step=>step.capability))]);
    tasks.push(Object.freeze({id:row.id,workspaceId:row.workspace_id,
      capability:capabilities.length===1?capabilities[0]:'agent',capabilities,kind:'journal',
      status:summary.status,revision:summary.revision,createdAt:row.created_at,updatedAt:row.created_at}));
  }
  return Object.freeze({tasks:Object.freeze(tasks),truncated:result.results.length>JOURNAL_LIST_LIMIT});
}
export async function handleCoreTasksRequest(request, env, {getSession, now=()=>Math.floor(Date.now()/1000)}={}) {
  if (env.BOR_CORE_TASKS_READ_ENABLED!=='true') return json({error:'Endpoint belum tersedia.'},404);
  if (request.method!=='GET') return json({error:'Metode tidak didukung.'},405,{Allow:'GET'});
  if (new URL(request.url).search) return json({error:'Parameter tidak didukung.'},400);
  try {
    const user=await getSession(request,env);
    if(!user) return json({error:'Masuk untuk melihat tugas.'},401);
    const ownerId=user.id;
    if(!id(ownerId)) throw Error('invalid_session_subject');
    const studio=env.BOR_IMAGE_CHAT_HISTORY_ENABLED==='true',research=env.BOR_CORE_RESEARCH_HANDOFF_ENABLED==='true';
    const journals=env.BOR_CORE_JOURNAL_READ_ENABLED==='true'&&env.BOR_CORE_JOURNAL_LIST_ENABLED==='true';
    const sources=[{capability:'studio',status:studio?'available':'disabled'}];
    if(research)sources.push({capability:'research',status:'available'});
    if(!studio&&!research&&!journals)return json({version:1,tasks:[],sources});
    if(!env.DB?.prepare||!env.CHAT_LIMITER?.limit) throw Error('task_read_unavailable');
    const limit=await env.CHAT_LIMITER.limit({key:'core-tasks:'+ownerId});
    if(!limit||typeof limit.success!=='boolean') throw Error('task_read_unavailable');
    if(!limit.success) return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
    if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat tugas.'},401);
    const checkpoint=async()=>{if((await getSession(request,env))?.id!==ownerId)throw sessionRevoked;};
    const projected=journals?await listJournalTasks(env.DB,ownerId,checkpoint):null;
    let studioTasks=[],researchTasks=[];
    if(studio){
      if(journals)await checkpoint();
      studioTasks=await listStudioTasks(env.DB,ownerId,now());
    }
    if(research){
      if(journals||studio)await checkpoint();
      researchTasks=await listSavedResearchTasks(env.DB,ownerId,env.BOR_CORE_JOURNAL_READ_ENABLED==='true');
    }
    const tasks=[...studioTasks,...researchTasks,...(projected?.tasks??[])];
    // Match the detail endpoint: never return owner metadata after the session
    // is revoked or replaced during asynchronous reads. Pin the original ID.
    if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat tugas.'},401);
    tasks.sort((a,b)=>b.createdAt-a.createdAt||(a.id<b.id?1:a.id>b.id?-1:0)||(a.capability<b.capability?-1:a.capability>b.capability?1:0));
    return json({version:1,tasks:tasks.slice(0,50),sources,...(projected?{journalCoverage:{limit:JOURNAL_LIST_LIMIT,truncated:projected.truncated||tasks.length>50}}:{})});
  } catch(error) {
    if(error===sessionRevoked)return json({error:'Masuk untuk melihat tugas.'},401);
    return json({error:'Riwayat tugas belum tersedia.',code:'core_tasks_unavailable'},503);
  }
}
