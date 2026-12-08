import {json} from '../http.js';
import {readTaskJournalSummary} from './task-journal-read.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
// Personal workspaces only. The scoped journal lookup enforces the owner FK.
// This route does not authorize execution, expose receipts or change state.
export async function handleCoreTaskDetail(request,env,{getSession}={}){
 if(env.BOR_CORE_TASKS_READ_ENABLED!=='true'||env.BOR_CORE_JOURNAL_READ_ENABLED!=='true')return json({error:'Endpoint belum tersedia.'},404);
 if(request.method!=='GET')return json({error:'Metode tidak didukung.'},405,{Allow:'GET'});
 const params=new URL(request.url).searchParams;
 const workspaceId=params.get('workspaceId'),taskId=params.get('taskId');
 const includeReadiness=params.get('include')==='readiness';
 if(params.size!==(includeReadiness?3:2)||params.getAll('workspaceId').length!==1||params.getAll('taskId').length!==1||!id(workspaceId)||!id(taskId))return json({error:'Referensi tugas tidak valid.'},400);
 try{
  const user=await getSession(request,env);
  if(!user)return json({error:'Masuk untuk melihat tugas.'},401);
  const ownerId=user.id;
  if(!id(ownerId)||!env.DB?.prepare||!env.CHAT_LIMITER?.limit)throw Error('task_detail_unavailable');
  const limit=await env.CHAT_LIMITER.limit({key:'core-tasks:'+ownerId});
  if(typeof limit?.success!=='boolean')throw Error('task_detail_unavailable');
  if(!limit.success)return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
  if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat tugas.'},401);
  const summary=await readTaskJournalSummary(env.DB,{userId:ownerId,workspaceId,taskId},{includeReadiness});
  if((await getSession(request,env))?.id!==ownerId)return json({error:'Masuk untuk melihat tugas.'},401);
  return summary?json({version:1,task:summary}):json({error:'Tugas tidak ditemukan.'},404);
 }catch{return json({error:'Detail tugas belum tersedia.',code:'core_task_detail_unavailable'},503);}
}
