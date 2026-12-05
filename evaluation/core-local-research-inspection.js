// Local SQLite evaluation only. Fixed, zero-cost evidence inspection; no model,
// network, shell, connector, background dispatch, or generic handler execution.
import {randomUUID} from 'node:crypto';
import {createCoreContext} from '../src/core/contracts.js';
import {createCoreRegistry} from '../src/core/registry.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
import {readStudioResearchEvidence} from '../src/core/research-artifact.js';
import {createTaskJournal} from './core-task-journal.js';
import {resolveArtifactHandoff} from './core-artifact-handoff.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const action='studio.inspect_research';
const registry=createCoreRegistry([{key:action,permission:action,effect:'read',dataClass:'private',inputSchemaId:'research.saved-reference.v1',outputSchemaId:'research.inspection-status.v1',maxCostMicroUsd:0}]);
export function createLocalResearchInspection(db,{readPolicy,clock=Date.now}={}){
 if(typeof readPolicy!=='function'||typeof clock!=='function')throw Error('invalid_inspection_adapters');
 const journal=createTaskJournal(db);
 // Adapt the existing reader to local SQLite. Never accept an external handler.
 const reader={prepare(sql){if(!/^\s*SELECT\b/i.test(sql))throw Error('inspection_read_only');return {bind(...args){return {first:async()=>db.prepare(sql).get(Object.fromEntries(args.map((value,i)=>['?'+(i+1),value])))??null};}};}};
 const reference=scope=>{
  const rows=db.prepare(`SELECT h.artifact_id,h.digest,h.producer_task_id FROM core_chat_research h
    JOIN messages m ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id AND m.role='assistant'
    JOIN conversations c ON c.id=m.conversation_id AND c.user_id=m.user_id
    WHERE h.user_id=? AND h.workspace_id=? AND h.studio_task_id=? LIMIT 2`).all(scope.userId,scope.workspaceId,scope.taskId);
  if(rows.length!==1)throw Error('inspection_reference_unavailable');
  const row=rows[0];if(!id(row.artifact_id)||!id(row.producer_task_id)||typeof row.digest!=='string'||!/^[a-f0-9]{64}$/.test(row.digest))throw Error('inspection_reference_invalid');
  return Object.freeze({artifactId:row.artifact_id,version:1,digest:row.digest,producerTaskId:row.producer_task_id});
 };
 const policyFor=(scope,requestId)=>{
  const policy=readPolicy(scope,action),now=clock();
  if(policy?.enabled!==true)throw Error('inspection_disabled');
  const context=createCoreContext({principal:{kind:'user',subjectId:scope.userId},workspaceId:scope.workspaceId,taskId:scope.taskId,requestId,channel:'api',deadlineAt:policy.deadlineAt,maxCostMicroUsd:0,maxSteps:64},now);
  if(!Array.isArray(policy.allowedPermissions)||policy.allowedPermissions.length>256||!policy.allowedPermissions.every(id)||!policy.allowedPermissions.includes(action))throw Error('inspection_permission_required');
  return {context,now,allowedPermissions:Object.freeze([...policy.allowedPermissions])};
 };
 return Object.freeze({async execute(authenticatedSession,target){
  if(!id(authenticatedSession?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId,target.stepId,target.requestId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>509)throw Error('invalid_inspection_target');
  const scope=Object.freeze({userId:authenticatedSession.id,workspaceId:target.workspaceId,taskId:target.taskId});
  const {stepId,requestId,expectedRevision}=target;
  const state=journal.read(scope);
  if(state.revision!==expectedRevision)throw Error('stale_revision');
  const step=state.steps.find(s=>s.id===stepId);
  if(step?.capability!=='studio'||step.action!==action||step.approvalRef!==null)throw Error('inspection_action_unavailable');
  const policy=policyFor(scope,requestId);
  const readiness=inspectTaskReadiness({...policy,state,registry});
  if(readiness.steps.find(s=>s.stepId===stepId)?.disposition!=='admission_required')throw Error('inspection_not_ready');
  const ref=reference(scope),runId='local:'+randomUUID();
  const started=journal.append(scope,'start:'+runId,{taskId:scope.taskId,expectedRevision,type:'start',stepId,runId,admissionRef:'admit:'+runId});
  let outcome='failed';
  try{
   const artifact=await readStudioResearchEvidence(reader,{userId:scope.userId,workspaceId:scope.workspaceId,targetTaskId:scope.taskId},ref);
   const currentRef=reference(scope);
   // The SQL reader checks the finish and evidence hash; also require the
   // entire producer journal to replay, using the shared offline handoff gate.
   const proof=resolveArtifactHandoff(db,{userId:scope.userId,workspaceId:scope.workspaceId,targetTaskId:scope.taskId},ref);
   if(proof?.kind==='research'&&proof.producerTaskId===ref.producerTaskId&&
      artifact?.producerTaskId===proof.producerTaskId&&artifact.producerRevision===proof.producerRevision&&
      artifact.receiptRef===proof.producerReceiptRef&&artifact.digest===proof.digest&&
      JSON.stringify(currentRef)===JSON.stringify(ref))outcome='succeeded';
   // Recheck consent/clock before publishing even the small status result.
   const latestPolicy=policyFor(scope,requestId);
   if(latestPolicy.now>=policy.context.deadlineAt)outcome='cancelled';
  }catch{outcome='failed';}
  const current=journal.read(scope),running=current.steps.find(s=>s.id===stepId);
  if(running?.status!=='running'||running.runId!==runId||running.admissionRef!=='admit:'+runId||
     !(current.revision===started.revision||current.stopping&&current.revision===started.revision+1))throw Error('inspection_revision_changed');
  if(current.stopping)outcome='cancelled';
  const done=journal.append(scope,'finish:'+runId,{taskId:scope.taskId,expectedRevision:current.revision,type:'finish',stepId,runId,receiptRef:'receipt:'+runId,outcome});
  return Object.freeze({taskId:scope.taskId,stepId,revision:done.revision,status:done.status,outcome});
 }});
}
