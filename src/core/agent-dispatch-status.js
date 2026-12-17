// Read-only server composition for bounded Agent recovery. Not a route or dispatch authority.
import {createAutomationSessionResolver} from './automation-session.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});
const samePrincipal=(a,b)=>a&&b&&a.kind==='user'&&b.kind===a.kind&&a.subjectId===b.subjectId&&a.sessionRef===b.sessionRef&&a.expiresAt===b.expiresAt;
const query=`SELECT c.claimed_at,c.accepted_at,c.acceptance_digest,c.observation_digest,c.observed_acceptance_digest,
 p.response_id,p.acceptance_digest AS pin_digest,j.revision
 FROM core_agent_external_claims c
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 LEFT JOIN core_agent_response_pins p USING(user_id,workspace_id,task_id,run_id)
 WHERE c.user_id=? AND c.workspace_id=? AND c.task_id=? AND c.run_id=? AND j.revision=? LIMIT 2`;
export function createAgentDispatchStatus(db,{resolveSession=createAutomationSessionResolver(db)}={}){
 if(typeof db?.prepare!=='function'||typeof resolveSession!=='function')throw Error('agent_status_unconfigured');
 return async function inspect(request,target){
  try{
   if(!(request instanceof Request)||request.method!=='POST'||new URL(request.url).protocol!=='https:'||
      request.headers.get('Origin')!==new URL(request.url).origin||request.headers.get('Sec-Fetch-Site')==='cross-site'||
      !target||Object.keys(target).length!==4||![target.workspaceId,target.taskId,target.runId].every(id)||
      !Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>512)return unavailable();
   const {workspaceId,taskId,runId,expectedRevision}=target;
   const a=await resolveSession(request);
   if(a?.kind!=='user'||!id(a.subjectId))return unavailable();
   const r=await db.prepare(query).bind(a.subjectId,workspaceId,taskId,runId,expectedRevision).all();
   if(r?.success!==true||r.results?.length!==1)return unavailable();
   const x=r.results[0];
   if(x.revision!==expectedRevision||!time(x.claimed_at))return unavailable();
   let status;
   if(x.acceptance_digest===null&&x.accepted_at===null&&x.observation_digest===null&&x.observed_acceptance_digest===null&&x.response_id===null&&x.pin_digest===null)status='dispatch_outcome_unknown';
   else if(hex(x.acceptance_digest)&&time(x.accepted_at)&&x.accepted_at>=x.claimed_at&&
     typeof x.response_id==='string'&&/^resp_[A-Za-z0-9_-]{1,250}$/.test(x.response_id)&&x.pin_digest===x.acceptance_digest){
    if(x.observation_digest===null&&x.observed_acceptance_digest===null)status='acceptance_recorded';
    else if(hex(x.observation_digest)&&x.observed_acceptance_digest===x.acceptance_digest)status='observation_recorded';
   }
   if(!status||!samePrincipal(a,await resolveSession(request)))return unavailable();
   return Object.freeze({status,revision:expectedRevision,authorization:'not_granted',retryAllowed:false});
  }catch{return unavailable();}
 };
}
