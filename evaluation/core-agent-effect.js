// Offline evidence evaluation and optional metadata persistence. Trusted server supplies authenticated
// scope, original canonical proposal and independent effect verifier. No dispatch,
// journal completion, automatic retry or external permission is granted here.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const where='user_id=? AND workspace_id=? AND task_id=?';
export function createAgentEffectInspector(db,{verifyEffect,now=()=>Date.now()}={}){
 if(typeof verifyEffect!=='function'||typeof now!=='function')throw Error('agent_effect_config_required');
 const journal=createTaskJournal(db);
 const result=(status,details={})=>Object.freeze({status,...details,authorization:'not_granted'});
 const unavailable=()=>result('evidence_unavailable');
 async function inspect(session,target,persist=false){
  if(!id(session?.id))throw Error('authentication_required');
  const p=Object.freeze({...target?.proposal}),approvalId=target?.approvalId,receiptRef=target?.receiptRef,revision=target?.expectedRevision;
  if(p.userId!==session.id||!id(approvalId)||!id(receiptRef)||!Number.isSafeInteger(revision)||revision<1||revision>512)throw Error('invalid_agent_effect_target');
  const proposalDigest=agentApprovalProposalDigest(p);
  const scope=Object.freeze({userId:p.userId,workspaceId:p.workspaceId,taskId:p.taskId}),keys=[scope.userId,scope.workspaceId,scope.taskId];
  const readProof=state=>{
   assertGenericJournalTask(state);
   const step=state.steps.find(s=>s.id===p.stepId);
   if(state.revision!==revision||step?.capability!=='agent'||step.action!==p.action||step.approvalRef!==approvalId||step.runId!==p.runId||step.admissionRef!==p.admissionRef)return null;
   const row=db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?').get(...keys,approvalId);
   if(!row||row.proposal_digest!==proposalDigest||![row.issued_at,row.expires_at,row.consumed_at].every(time)||row.consumed_at<row.issued_at||row.consumed_at>=row.expires_at)return null;
   const head=db.prepare('SELECT plan_json,revision FROM core_task_journals WHERE '+where).get(...keys);
   if(head.revision!==state.revision)return null;
   const events=db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').all(...keys);
   let before=createTaskState(scope.taskId,{steps:JSON.parse(head.plan_json)});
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
  };
  const read=()=>journal.withSnapshot(scope,readProof);
  let initial;try{initial=read();}catch{return unavailable();}
  const started=now();if(!initial||!time(started)||started<initial.consumedAt)return unavailable();
  const binding=Object.freeze({scope,stepId:p.stepId,action:p.action,runId:p.runId,admissionRef:p.admissionRef,approvalId,proposalDigest,targetDigest:p.targetDigest,actionDigest:p.actionDigest,receiptRef,expectedRevision:revision,bindingDigest:initial.bindingDigest});
  let evidence;try{
   const raw=await verifyEffect(binding);
   evidence={verified:raw?.verified,bindingDigest:raw?.bindingDigest,receiptRef:raw?.receiptRef,effectDigest:raw?.effectDigest,observedAt:raw?.observedAt};
   return journal.withSnapshot(scope,state=>{
    const finished=now(),current=readProof(state);
    if(!current||JSON.stringify(current)!==JSON.stringify(initial)||!time(finished)||finished<started||evidence.verified!==true||evidence.bindingDigest!==binding.bindingDigest||evidence.receiptRef!==receiptRef||!hex(evidence.effectDigest)||!time(evidence.observedAt)||evidence.observedAt<started||evidence.observedAt>finished)return unavailable();
    const observationDigest=hash(['agent-effect-observation-v1',binding.bindingDigest,evidence.effectDigest,evidence.observedAt]);
    const details={taskId:scope.taskId,revision,stepId:p.stepId,receiptRef,observationDigest};
    if(!persist)return result('effect_observed',details);
    // One observation per scoped run; a conflicting replay requires review.
    // Revalidate and insert under the same journal lock. Never finish a task here.
    const values=[approvalId,revision,receiptRef,binding.bindingDigest,evidence.effectDigest,evidence.observedAt,observationDigest];
    db.prepare(`INSERT INTO core_agent_effect_observations(user_id,workspace_id,task_id,run_id,approval_id,observed_revision,receipt_ref,binding_digest,effect_digest,observed_at,observation_digest)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,workspace_id,task_id,run_id) DO NOTHING`).run(...keys,p.runId,...values);
    const row=db.prepare('SELECT approval_id,observed_revision,receipt_ref,binding_digest,effect_digest,observed_at,observation_digest FROM core_agent_effect_observations WHERE '+where+' AND run_id=?').get(...keys,p.runId);
    if(!row||JSON.stringify(Object.values(row))!==JSON.stringify(values)||JSON.stringify(readProof(state))!==JSON.stringify(initial))throw Error('agent_effect_observation_conflict');
    return result('effect_recorded',details);
   });
  }catch{return unavailable();}
 }
 return Object.freeze({inspect:(session,target)=>inspect(session,target),record:(session,target)=>inspect(session,target,true)});
}
