// Offline planning bridge. Inputs are trusted server snapshots and policy,
// not browser/model claims. Output is advisory, never a dispatch permit.
import {inspectTaskReadiness} from './task-scheduler.js';
import {selectModelCandidate} from './model-selection.js';
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function inspectTaskModel({context,state,registry,now,allowedPermissions,stepId,policy,candidates,remainingMicroUsd}={}){
  if(!id(stepId)||!integer(remainingMicroUsd)||typeof registry?.get!=='function')throw new TypeError('invalid_task_model_input');
  // Read each descriptor once for consistent classification and cost ceiling.
  const descriptors=new Map();
  const snapshot={get(action){if(!descriptors.has(action)){const d=registry.get(action);descriptors.set(action,d&&Object.freeze({...d}));}return descriptors.get(action);}};
  const readiness=inspectTaskReadiness({context,state,registry:snapshot,now,allowedPermissions});
  const candidate=readiness.steps.find(s=>s.stepId===stepId);
  const result=(status,selection=null)=>Object.freeze({taskId:readiness.taskId,expectedRevision:readiness.expectedRevision,stepId,status,selection});
  if(!candidate)return result(readiness.status==='candidates'?'step_not_ready':readiness.status);
  // Approval remains a separate gate; planning an approved candidate does not consume consent.
  if(candidate.disposition!=='admission_required'&&candidate.disposition!=='approval_verification_required'&&candidate.disposition!=='approval_required')return result(candidate.disposition);
  if(!policy||policy.action!==candidate.action)return result('model_policy_required');
  const step=state.steps.find(s=>s.id===stepId);
  if(step.capability==='forge'&&(policy.profile!=='coding'||policy.requiredModel?.provider!=='openai'||policy.allowAlternative!==false))return result('model_policy_required');
  const selection=selectModelCandidate(candidates,{capability:policy.profile,minQuality:policy.minQuality,
    now,deadlineAt:context.deadlineAt,allowAlternative:policy.allowAlternative,requiredModel:policy.requiredModel,
    remainingMicroUsd:Math.min(context.maxCostMicroUsd,remainingMicroUsd,descriptors.get(candidate.action).maxCostMicroUsd)});
  // A candidate never consumes approvals, reserves budget, or starts execution.
  return result(candidate.disposition,selection);
}
