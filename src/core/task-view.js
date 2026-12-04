// First shared Tasks read adapter. The existing Studio job table is the source
// of truth; no new lifecycle, dispatch, file access or financial operations.
import { json } from '../http.js';
const statuses = Object.freeze({queued:'pending',processing:'running',completed:'succeeded',failed:'failed'});
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const seconds = value => Number.isSafeInteger(value) && value >= 0;
export async function listStudioTasks(db, ownerId, now) {
  if (!id(ownerId) || !seconds(now)) throw new TypeError('invalid_task_read_scope');
  const result = await db.prepare("SELECT id, status, error_code, created_at, updated_at, expires_at FROM image_jobs WHERE user_id=? AND status!='expired' AND (status!='completed' OR expires_at>?) ORDER BY created_at DESC, id DESC LIMIT 50").bind(ownerId,now).all();
  if (!Array.isArray(result?.results) || result.results.length>50) throw Error('invalid_task_rows');
  return Object.freeze(result.results.map(row=>{
    if (!row || !id(row.id) || !Object.hasOwn(statuses,row.status) || !seconds(row.created_at) || !seconds(row.updated_at) || !seconds(row.expires_at) || row.updated_at<row.created_at || (row.status==='completed' && row.expires_at<=now)) throw Error('invalid_task_row');
    return Object.freeze({id:row.id,capability:'studio',kind:'image',
      status:row.error_code==='image_provider_billing_unverified'?'reconciliation_required':statuses[row.status],
      createdAt:row.created_at,updatedAt:row.updated_at});
  }));
}
export async function handleCoreTasksRequest(request, env, {getSession, now=()=>Math.floor(Date.now()/1000)}={}) {
  if (env.BOR_CORE_TASKS_READ_ENABLED!=='true') return json({error:'Endpoint belum tersedia.'},404);
  if (request.method!=='GET') return json({error:'Metode tidak didukung.'},405,{Allow:'GET'});
  if (new URL(request.url).search) return json({error:'Parameter tidak didukung.'},400);
  try {
    const user=await getSession(request,env);
    if(!user) return json({error:'Masuk untuk melihat tugas.'},401);
    if(!id(user.id)) throw Error('invalid_session_subject');
    if(env.BOR_IMAGE_CHAT_HISTORY_ENABLED!=='true') return json({version:1,tasks:[],sources:[{capability:'studio',status:'disabled'}]});
    if(!env.DB?.prepare||!env.CHAT_LIMITER?.limit) throw Error('task_read_unavailable');
    const limit=await env.CHAT_LIMITER.limit({key:'core-tasks:'+user.id});
    if(!limit||typeof limit.success!=='boolean') throw Error('task_read_unavailable');
    if(!limit.success) return json({error:'Terlalu banyak permintaan.'},429,{'Retry-After':'60'});
    const tasks=await listStudioTasks(env.DB,user.id,now());
    return json({version:1,tasks,sources:[{capability:'studio',status:'available'}]});
  } catch { return json({error:'Riwayat tugas belum tersedia.',code:'core_tasks_unavailable'},503); }
}
