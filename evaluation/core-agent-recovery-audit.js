// Offline read-only recovery classification. No lifecycle transition, dispatch,
// retry, budget release or external authorization. Trusted caller owns session.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {agentApprovalProposalDigest} from './core-approval.js';
import {readAgentEffectProof} from './core-agent-effect-proof.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const where='user_id=? AND workspace_id=? AND task_id=?';
export function createAgentRecoveryAudit(db,{now=()=>Date.now()}={}){
 if(typeof now!=='function')throw Error('agent_recovery_config_required');
 const journal=createTaskJournal(db);
 const result=(status,details={})=>Object.freeze({status,...details,authorization:'not_granted',retryAllowed:false});
 return Object.freeze({inspect(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  const p=Object.freeze({...target?.proposal}),approvalId=target?.approvalId,receiptRef=target?.receiptRef,revision=target?.expectedRevision;
  if(p.userId!==session.id||!id(approvalId)||!id(receiptRef)||!Number.isSafeInteger(revision)||revision<1||revision>512)throw Error('invalid_agent_recovery_target');
  agentApprovalProposalDigest(p);
  const scope={userId:p.userId,workspaceId:p.workspaceId,taskId:p.taskId},keys=[p.userId,p.workspaceId,p.taskId];
  try{return journal.withSnapshot(scope,state=>{
   const step=state.steps.find(s=>s.id===p.stepId);
   if(state.revision!==revision||state.status!=='reconciliation_required'||step?.status!=='uncertain')return result('recovery_unavailable');
   const proof=readAgentEffectProof(db,state,p,approvalId,receiptRef,revision);
   const at=now();
   if(!proof||!time(at)||at<proof.consumedAt)return result('recovery_unavailable');
   const details={taskId:p.taskId,revision,stepId:p.stepId,receiptRef};
   const row=db.prepare('SELECT * FROM core_agent_effect_observations WHERE '+where+' AND run_id=?').get(...keys,p.runId);
   if(!row)return result('observation_required',details);
   // An older or conflicting observation cannot be promoted into recovery proof.
   if(row.finalized_revision!==null||row.approval_id!==approvalId||row.receipt_ref!==receiptRef||
      row.observed_revision!==revision||row.binding_digest!==proof.bindingDigest||!hex(row.effect_digest)||
      !time(row.observed_at)||row.observed_at<proof.consumedAt||row.observed_at>at||!hex(row.observation_digest)||
      row.observation_digest!==createHash('sha256').update(JSON.stringify(['agent-effect-observation-v1',row.binding_digest,row.effect_digest,row.observed_at])).digest('hex'))
     return result('observation_conflict',details);
   if(at-row.observed_at>60000)return result('observation_stale',details);
   return result('manual_reconciliation_required',{...details,observationDigest:row.observation_digest});
  });}catch{return result('recovery_unavailable');}
 }});
}
