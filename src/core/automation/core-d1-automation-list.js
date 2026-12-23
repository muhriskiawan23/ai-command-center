// Read-only owner-scoped list for the Tasks UI. No action grant or external calls.
import {createCoreDispatcher} from '../dispatcher.js';
import {automationScheduleListSnapshot,automationTaskKey,automationJournalStatus} from './core-d1-automation-enqueue.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const sessionRevoked=Symbol('automation_list_session_revoked');
async function decodeSchedule(row,userId,now){
  const {workspace_id:workspaceId,schedule_id:scheduleId,consent_version:consentVersion,workspace_title:workspaceTitle}=row;
  if(!id(workspaceId)||!id(scheduleId)||!Number.isSafeInteger(consentVersion)||consentVersion<1||typeof workspaceTitle!=='string'||workspaceTitle.length<1||workspaceTitle.length>180)throw Error('automation_list_unavailable');
  const scope={workspaceId,scheduleId,consentVersion,workspaceTitle};
  let safe={...scope,status:'unverified',intervalSeconds:null,nextDue:null,expiresAt:null,latestReview:null};
  try{
   if(typeof row.evidence!=='string'||row.evidence.length>20000)throw Error('unverified');
   const a=JSON.parse(row.evidence);
   if(!Array.isArray(a)||a.length!==16)throw Error('unverified');
   const [revoked,ref,interval,due,cRef,cInterval,issued,first,expiry,last,lastDue,rev,stored,count,e1,e2]=a;
   if(![0,1].includes(revoked)||!id(ref)||ref!==cRef||!Number.isSafeInteger(interval)||interval<60||interval>2592000||interval!==cInterval||![due,issued,first,expiry].every(time)||first<=issued||expiry<=first||expiry-issued>2592000||due<first||(due-first)%interval!==0||now<issued)throw Error('unverified');
   let latestReview=null;
   if(last!==null){
    if(!time(lastDue)||lastDue<first||lastDue>=due||lastDue>=expiry||(lastDue-first)%interval!==0||last!==await automationTaskKey([userId,workspaceId,scheduleId,consentVersion],lastDue))throw Error('unverified');
    const status=automationJournalStatus(last,rev,stored,count,e1,e2);
    if(status==='unverified')throw Error('unverified');
    latestReview={taskId:last,dueAt:lastDue,status};
   }
   safe={...scope,status:revoked?'revoked':now>=expiry?'expired':'active',intervalSeconds:interval,nextDue:due,expiresAt:expiry,latestReview};
  }catch{/* Show the scoped row, but do not claim consent or task state. */}
  return safe;
}

export async function readD1AutomationList(db,userId,now,checkpoint=async()=>{}){
 if(!id(userId)||!time(now)||typeof db?.prepare!=='function')throw Error('automation_list_unavailable');
 const result=await db.prepare(automationScheduleListSnapshot).bind(userId).all();
 if(result?.success!==true||!Array.isArray(result.results)||result.results.length>9)throw Error('automation_list_unavailable');
 // The snapshot already joins workspaces by exact owner. Group only those
 // server-read rows, then authorize all affected workspaces in live D1 at
 // both Dispatcher boundaries without expanding the two-query D1 budget.
 // No caller-supplied owner/action or fake task.
 const groups=new Map();
 for(const row of result.results.slice(0,8)){
  if(!id(row.workspace_id))throw Error('automation_list_unavailable');
  if(!groups.has(row.workspace_id))groups.set(row.workspace_id,[]);
  groups.get(row.workspace_id).push(row);
 }
 let schedules=[],workspaceResult;
 if(groups.size){
  const authorize=async({principal,workspaceIds,phase})=>{
   if(principal.subjectId!==userId||!workspaceIds.every(w=>groups.has(w)))return false;
   // Initial authorization is proven by the owner/workspace JOIN in the
   // schedule snapshot. Revalidate all those IDs with the live owner-scoped
   // workspace projection before returning anything. Include the normal
   // first nine workspaces even when scheduled IDs lie outside that page.
   if(phase==='before')return true;
   if(phase!=='after')return false;
   const scope=await db.prepare(`SELECT id,title FROM core_workspaces WHERE user_id=?
    AND (id IN (SELECT id FROM core_workspaces WHERE user_id=? ORDER BY id LIMIT 9)
    OR id IN (${workspaceIds.map(()=>'?').join(',')})) ORDER BY id LIMIT 17`).bind(userId,userId,...workspaceIds).all();
   if(scope?.success!==true||!Array.isArray(scope.results)||scope.results.length>9+workspaceIds.length)throw Error('automation_list_unavailable');
   const ids=new Set(scope.results.map(row=>row.id));
   if(ids.size!==scope.results.length||!workspaceIds.every(w=>ids.has(w)))return false;
   workspaceResult={success:true,results:scope.results.slice(0,9)};
   return true;
  };
  const dispatcher=createCoreDispatcher({mode:'observation',ports:{
   authenticate:async()=>{await checkpoint();return Object.freeze({kind:'user',subjectId:userId});},
   authorizeWorkspace:()=>false, // This adapter is registered only for the bounded bulk observation.
   authorizeWorkspaces:authorize,
   observations:{'automations.readScheduleReviews':{scope:'workspace',async read({principal,workspaceId}){
    const verified=[];
    for(const row of groups.get(workspaceId))verified.push(await decodeSchedule(row,principal.subjectId,now));
    return verified;
   }}}
  }});
  const observed=await dispatcher.observeWorkspaces([...groups.keys()].map(workspaceId=>({workspaceId,action:'automations.readScheduleReviews'})));
  if(observed.status!=='observed')throw Error('automation_list_unavailable');
  schedules=observed.values.flat();
 }
 // With no schedules, keep the original standalone workspace projection.
 // Otherwise the Dispatcher's final session check follows that same live read.
 if(!workspaceResult){
  await checkpoint();
  workspaceResult=await db.prepare('SELECT id,title FROM core_workspaces WHERE user_id=? ORDER BY id LIMIT 9').bind(userId).all();
 }
 if(workspaceResult?.success!==true||!Array.isArray(workspaceResult.results)||workspaceResult.results.length>9)throw Error('automation_list_unavailable');
 const workspaces=workspaceResult.results.slice(0,8).map(w=>{if(!id(w.id)||typeof w.title!=='string'||!w.title.length||w.title.length>180)throw Error('automation_list_unavailable');return {id:w.id,title:w.title};});
 return {version:1,schedules,truncated:result.results.length>8,workspaces,workspacesTruncated:workspaceResult.results.length>8};
}
const json=(status,data,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
export async function handleD1AutomationList(request,env,{getSession,now=()=>Math.floor(Date.now()/1000)}={}){
 if(env.BOR_CORE_AUTOMATIONS_ENABLED!=='true')return json(404,{error:'Endpoint belum tersedia.'});
 if(request.method!=='GET')return json(405,{error:'Metode tidak didukung.'},{Allow:'GET'});
 const url=new URL(request.url);
 if(url.search)return json(400,{error:'Parameter tidak valid.'});
 try{
  const user=await getSession(request,env);
  if(!user)return json(401,{error:'Masuk untuk melihat jadwal.'});
  const owner=user.id;
  if(!id(owner)||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('automation_list_unavailable');
  const rate=await env.CHAT_LIMITER.limit({key:'core-automations:'+owner});
  if(typeof rate?.success!=='boolean')throw Error('automation_list_unavailable');
  if(!rate.success)return json(429,{error:'Terlalu banyak permintaan.'},{'Retry-After':'60'});
  if((await getSession(request,env))?.id!==owner)return json(401,{error:'Masuk untuk melihat jadwal.'});
  const checkpoint=async()=>{if((await getSession(request,env))?.id!==owner)throw sessionRevoked;};
  const data=await readD1AutomationList(env.DB,owner,now(),checkpoint);
  if((await getSession(request,env))?.id!==owner)return json(401,{error:'Masuk untuk melihat jadwal.'});
  return json(200,data);
 }catch(error){if(error===sessionRevoked)return json(401,{error:'Masuk untuk melihat jadwal.'});return json(503,{error:'Daftar jadwal belum tersedia.'});}
}
