// Local shared evidence proof; caller holds the journal transaction.
import {createHash} from 'node:crypto';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
const time=x=>Number.isSafeInteger(x)&&x>=0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const where='user_id=? AND workspace_id=? AND task_id=?';
export function readAgentEffectProof(db,state,p,approvalId,receiptRef,revision,finalized=false){
   const keys=[p.userId,p.workspaceId,p.taskId];
   const row=db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?').get(...keys,approvalId);
   const head=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
   const allEvents=db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
   return deriveAgentEffectProof(state,p,approvalId,receiptRef,revision,{row,head,allEvents},finalized);
}
// Pure proof derivation shared by synchronous SQLite and asynchronous D1 snapshots.
export function deriveAgentEffectProof(state,p,approvalId,receiptRef,revision,{row,head,allEvents},finalized=false){
   const proposalDigest=agentApprovalProposalDigest(p);
   assertGenericJournalTask(state);
   const step=state.steps.find(s=>s.id===p.stepId);
   if(state.revision!==revision||step?.capability!=='agent'||step.action!==p.action||step.approvalRef!==approvalId||step.runId!==p.runId||step.admissionRef!==p.admissionRef)return null;
   if(!row||row.proposal_digest!==proposalDigest||![row.issued_at,row.expires_at,row.consumed_at].every(time)||row.consumed_at<row.issued_at||row.consumed_at>=row.expires_at)return null;
   if(!head||head.revision!==state.revision+(finalized?1:0))return null;
   const events=finalized?allEvents.slice(0,-1):allEvents;
   if(events.length!==state.revision)return null;
   let before=createTaskState(p.taskId,{steps:JSON.parse(head.plan_json)});
   for(const event of events.slice(0,p.expectedRevision))before=applyTaskEvent(before,JSON.parse(event.event_json));
   if(before.revision!==p.expectedRevision||agentApprovalSnapshotDigest(before)!==p.snapshotDigest)return null;
   const tail=events.slice(p.expectedRevision).map(e=>JSON.parse(e.event_json));
   const start=tail.shift();
   if(start?.type!=='start'||start.stepId!==p.stepId||start.runId!==p.runId||start.admissionRef!==p.admissionRef||start.expectedRevision!==p.expectedRevision)return null;
   if(tail[0]?.type==='cancel_requested')tail.shift();
   if(step.status==='uncertain'){
    if(state.status!=='reconciliation_required'||step.receiptRef!==receiptRef||tail.length!==1||tail[0].type!=='finish'||tail[0].outcome!=='uncertain'||tail[0].receiptRef!==receiptRef||tail[0].stepId!==p.stepId||tail[0].runId!==p.runId)return null;
   }else if(step.status!=='running'||!['running','stopping'].includes(state.status)||tail.length!==0)return null;
   const bindingDigest=hash(['agent-effect-binding-v1',proposalDigest,approvalId,receiptRef,revision,row,head.plan_json,events]);
   return {bindingDigest,consumedAt:row.consumed_at,state:step.status};
}
