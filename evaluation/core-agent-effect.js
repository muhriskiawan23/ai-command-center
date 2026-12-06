// Offline evidence evaluation and optional metadata persistence. Trusted server supplies authenticated
// scope, original canonical proposal and independent effect verifier. No dispatch,
// journal completion, automatic retry or external permission is granted here.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {agentApprovalProposalDigest} from './core-approval.js';
import {readAgentEffectProof} from './core-agent-effect-proof.js';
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
  const ownerId=session?.id;
  if(!id(ownerId))throw Error('authentication_required');
  const p=Object.freeze({...target?.proposal}),approvalId=target?.approvalId,receiptRef=target?.receiptRef,revision=target?.expectedRevision;
  if(p.userId!==ownerId||!id(approvalId)||!id(receiptRef)||!Number.isSafeInteger(revision)||revision<1||revision>512)throw Error('invalid_agent_effect_target');
  const proposalDigest=agentApprovalProposalDigest(p);
  const scope=Object.freeze({userId:p.userId,workspaceId:p.workspaceId,taskId:p.taskId}),keys=[scope.userId,scope.workspaceId,scope.taskId];
  const readProof=state=>readAgentEffectProof(db,state,p,approvalId,receiptRef,revision);
  const read=()=>journal.withSnapshot(scope,readProof);
  let initial;try{initial=read();}catch{return unavailable();}
  const started=now();if(!initial||!time(started)||started<initial.consumedAt)return unavailable();
  const binding=Object.freeze({scope,stepId:p.stepId,action:p.action,runId:p.runId,admissionRef:p.admissionRef,approvalId,proposalDigest,targetDigest:p.targetDigest,actionDigest:p.actionDigest,receiptRef,expectedRevision:revision,bindingDigest:initial.bindingDigest});
  let evidence;try{
   const raw=await verifyEffect(binding);
   evidence={verified:raw?.verified,bindingDigest:raw?.bindingDigest,receiptRef:raw?.receiptRef,effectDigest:raw?.effectDigest,observedAt:raw?.observedAt};
   return journal.withSnapshot(scope,state=>{
    const finished=now(),current=readProof(state);
    if(session?.id!==ownerId||!current||JSON.stringify(current)!==JSON.stringify(initial)||!time(finished)||finished<started||evidence.verified!==true||evidence.bindingDigest!==binding.bindingDigest||evidence.receiptRef!==receiptRef||!hex(evidence.effectDigest)||!time(evidence.observedAt)||evidence.observedAt<started||evidence.observedAt>finished)return unavailable();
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
