// Offline D1 rehearsal of the approved Agent step lifecycle: start, cancel and
// interrupted-run recovery. No dispatch, success finalization, retry or runtime
// wiring. D1 batch is one transaction: each fence below aborts every write when
// its precondition changed after the snapshot was read.
import {createHash} from 'node:crypto';
import {applyTaskEvent,createTaskState} from '../src/core/task-state.js';
import {assertGenericJournalTask,assertSerialTaskStart} from '../src/core/task-admission.js';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const where='user_id=? AND workspace_id=? AND task_id=?';

export function createD1AgentRun(db,{clock=Date.now,leaseMs=300000}={}){
 if(typeof clock!=='function'||!Number.isSafeInteger(leaseMs)||leaseMs<1000)throw Error('invalid_agent_run_config');
 function keysOf(userId,target){
  const keys=[userId,target?.workspaceId,target?.taskId];
  if(!keys.every(id))throw Error('invalid_agent_run_target');
  return keys;
 }
 async function load(keys){
  const [head,history]=await db.batch([
   db.prepare('SELECT revision,plan_json FROM core_task_journals WHERE '+where).bind(...keys),
   db.prepare('SELECT revision,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').bind(...keys)
  ]);
  const row=head.results[0];
  if(!row)throw Error('journal_not_found');
  if(history.results.length!==row.revision)throw Error('journal_inconsistent');
  let state=createTaskState(keys[2],{steps:JSON.parse(row.plan_json)});
  for(const event of history.results){
   if(event.revision!==state.revision+1)throw Error('journal_inconsistent');
   state=applyTaskEvent(state,JSON.parse(event.event_json));
  }
  assertGenericJournalTask(state);
  return state;
 }
 const fence=(sql,...args)=>db.prepare(`SELECT json(CASE WHEN EXISTS (${sql}) THEN 'null' ELSE 'agent run changed' END)`).bind(...args);
 async function commit(keys,state,eventId,event,fences=[],writes=[]){
  if(!id(eventId))throw Error('invalid_event_id');
  const next=applyTaskEvent(state,event);
  await db.batch([
   ...fences,
   fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=?',...keys,state.revision),
   ...writes,
   db.prepare('UPDATE core_task_journals SET revision=? WHERE '+where+' AND revision=?').bind(next.revision,...keys,state.revision),
   db.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)')
    .bind(...keys,next.revision,eventId,JSON.stringify(event))
  ]);
  return next;
 }
 const result=(status,state)=>Object.freeze({status,taskId:state.taskId,revision:state.revision,
  authorization:'not_granted',retryAllowed:false});

 return Object.freeze({
  // Trusted server supplies the authenticated session, its token hash and the
  // proposal it recomputed. A recorded start is not a permit to dispatch.
  async start({session,sessionHash}={},target){
   const proposal=Object.freeze({...target?.proposal}),approvalId=target?.approvalId;
   const keys=keysOf(session?.id,target);
   const digest=agentApprovalProposalDigest(proposal);
   const sessionFence=prepareChatSessionWriteFence(db,session.id,sessionHash);
   const state=await load(keys);
   if(state.revision!==proposal.expectedRevision)throw Error('stale_revision');
   const step=state.steps.find(s=>s.id===proposal.stepId);
   if(!id(approvalId)||step?.capability!=='agent'||step.approvalRef!==approvalId||step.action!==proposal.action||
      proposal.userId!==keys[0]||proposal.workspaceId!==keys[1]||proposal.taskId!==keys[2]||
      proposal.snapshotDigest!==agentApprovalSnapshotDigest(state))throw Error('agent_approval_binding_mismatch');
   const event={taskId:keys[2],expectedRevision:state.revision,type:'start',stepId:step.id,
    runId:proposal.runId,admissionRef:proposal.admissionRef};
   assertSerialTaskStart(state,event);
   const now=clock();
   if(!time(now))throw Error('invalid_agent_run_clock');
   const approval=[...keys,approvalId,digest,now,now];
   const usable='user_id=? AND workspace_id=? AND task_id=? AND approval_id=? AND proposal_digest=? AND consumed_at IS NULL AND issued_at<=? AND expires_at>?';
   const next=await commit(keys,state,target.eventId,event,
    [sessionFence,fence('SELECT 1 FROM core_action_approvals WHERE '+usable,...approval)],
    [db.prepare('UPDATE core_action_approvals SET consumed_at=? WHERE '+usable).bind(now,...approval)]);
   return result('start_recorded',next);
  },
  async cancel({session,sessionHash}={},target){
   const keys=keysOf(session?.id,target);
   const sessionFence=prepareChatSessionWriteFence(db,session.id,sessionHash);
   const state=await load(keys);
   if(state.revision!==target.expectedRevision)throw Error('stale_revision');
   const next=await commit(keys,state,target.eventId,
    {taskId:keys[2],expectedRevision:state.revision,type:'cancel_requested'},[sessionFence]);
   return result('cancel_recorded',next);
  },
  // Trusted scheduler only, after a restart. A run past its lease has an unknown
  // external outcome: hold it for reconciliation and never start it again.
  async recoverInterrupted(scope){
   const keys=keysOf(scope?.userId,scope);
   const state=await load(keys);
   const step=state.steps.find(s=>s.status==='running'&&s.capability==='agent'&&s.approvalRef!==null);
   if(!step)return result('nothing_to_recover',state);
   const {results}=await db.prepare('SELECT consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?')
    .bind(...keys,step.approvalRef).all();
   const startedAt=results[0]?.consumed_at,now=clock();
   if(!time(startedAt)||!time(now))throw Error('agent_run_evidence_unavailable');
   if(now-startedAt<leaseMs)return result('lease_active',state);
   const receiptRef='interrupted:'+createHash('sha256').update(JSON.stringify([...keys,step.runId])).digest('hex');
   const next=await commit(keys,state,receiptRef,{taskId:keys[2],expectedRevision:state.revision,type:'finish',
    stepId:step.id,runId:step.runId,receiptRef,outcome:'uncertain'});
   return Object.freeze({...result('reconciliation_required',next),receiptRef});
  }
 });
}
