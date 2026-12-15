// Read-only proof for a trusted, already authenticated caller.
// No route, session creation, billing settlement, or authorization is granted.
// Production schema does not contain this evaluation table.
import {prepareTaskJournalRead,decodeTaskJournalRead} from './task-journal-read.js';
import {assertGenericJournalTask} from './task-admission.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const op=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const session=x=>typeof x==='string'&&/^sess_[A-Za-z0-9_-]{1,200}$/.test(x);
export async function readManagedAgentJournalPin(db,scope,{authenticateOwner}={}){
 try{
  const {userId,workspaceId,taskId,stepId,runId,operationKey,sessionId,kind}=scope??{};
  if(![userId,workspaceId,taskId,stepId,runId].every(id)||!op(operationKey)||!session(sessionId)||!['agent','forge'].includes(kind)||typeof authenticateOwner!=='function'||typeof db?.batch!=='function')return null;
  const s=Object.freeze({userId,workspaceId,taskId,stepId,runId,operationKey,sessionId,kind});
  if(await authenticateOwner(s)!==userId)return null;
  const pin=db.prepare(`SELECT p.start_revision,p.step_id,p.kind,p.operation_key,p.provider_session_id
    FROM core_managed_agent_session_pins p JOIN core_task_events e
    ON e.user_id=p.user_id AND e.workspace_id=p.workspace_id AND e.task_id=p.task_id AND e.revision=p.start_revision
    WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.run_id=?
    AND json_extract(e.event_json,'$.type')='start' AND json_extract(e.event_json,'$.stepId')=p.step_id
    AND json_extract(e.event_json,'$.runId')=p.run_id AND json_extract(e.event_json,'$.admissionRef')=p.operation_key
    LIMIT 2`).bind(userId,workspaceId,taskId,runId);
  const [journal,pins]=await db.batch([prepareTaskJournalRead(db,s),pin]);
  if(pins?.success!==true||pins.results?.length!==1)return null;
  const p=pins.results[0],state=decodeTaskJournalRead(journal,taskId);
  if(!state||!Number.isSafeInteger(p.start_revision)||p.start_revision<1||p.start_revision>state.revision)return null;
  assertGenericJournalTask(state);
  const step=state.steps.find(x=>x.id===stepId);
  if(state.steps.filter(x=>x.status==='running').length!==1||step?.status!=='running'||step.capability!==kind||step.action!==kind+'.managed_session'||step.runId!==runId||step.admissionRef!==operationKey||p.step_id!==stepId||p.kind!==kind||p.operation_key!==operationKey||p.provider_session_id!==sessionId)return null;
  if(await authenticateOwner(s)!==userId)return null;
  return Object.freeze({scope:s,revision:state.revision,startRevision:p.start_revision,stopping:state.stopping,authorization:'not_granted',settlementVerified:false});
 }catch{return null;}
}
