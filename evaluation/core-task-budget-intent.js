// Local evaluation: describe a reservation intent, never reserve or dispatch.
// A future atomic ledger writer must enforce operationKey uniqueness across UTC
// days and reject a changed binding for an already recorded operation.
import {createHash} from 'node:crypto';
import {createScopedTaskPlanning} from './core-scoped-task-planning.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const modelId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Ephemeral fence for the local reservation transaction; not a persisted binding.
export const taskBudgetSnapshotDigest=state=>digest(['core-budget-snapshot-v1',state]);
export function createTaskBudgetIntentInspector({journal,inspector,registry,readPolicyInputs,clock}={}){
 if(typeof clock!=='function')throw Error('invalid_budget_clock');
 return Object.freeze({inspect(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId,target.stepId,target.requestId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>510)throw Error('invalid_budget_target');
  const scope=Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId});
  const {stepId,requestId,expectedRevision}=target;
  const state=journal.read(scope);
  if(state.revision!==expectedRevision)throw Error('stale_revision');
  // Revisions alone cannot detect a legacy/corrupt plan changed in place.
  // Pin the full trusted journal snapshot across all planning reads.
  const snapshot=JSON.stringify(state);
  const verifySnapshot=current=>{
   if(current.revision!==expectedRevision)throw Error('stale_revision');
   if(JSON.stringify(current)!==snapshot)throw Error('reservation_snapshot_changed');
   return current;
  };
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0||now>8640000000000000)throw Error('invalid_budget_clock');
  const planning=createScopedTaskPlanning({journal:{read(s){return verifySnapshot(journal.read(s));}},inspector,registry,readPolicyInputs,clock:()=>now});
  const {plan}=planning.inspect({id:scope.userId},{workspaceId:scope.workspaceId,taskId:scope.taskId,stepId,requestId});
  if(plan.expectedRevision!==expectedRevision)throw Error('stale_revision');
  if(plan.taskId!==scope.taskId||plan.stepId!==stepId)throw Error('invalid_budget_plan_binding');
  verifySnapshot(journal.read(scope));
  const blocked=reason=>Object.freeze({status:'blocked',reason,taskId:scope.taskId,stepId,expectedRevision});
  if(plan.status!=='admission_required')return blocked(plan.status);
  const step=state.steps.find(s=>s.id===stepId),selection=plan.selection;
  if(!step||step.status!=='pending'||step.approvalRef!==null)return blocked('approval_verification_required');
  if(selection?.status!=='candidate'||selection.requiresReservation!==true)return blocked('model_unavailable');
  if(!modelId(selection.provider)||!modelId(selection.modelId)||!Number.isSafeInteger(selection.estimatedCostMicroUsd)||selection.estimatedCostMicroUsd<1)return blocked('positive_cost_estimate_required');
  const day=new Date(now).toISOString().slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('invalid_budget_day');
  const operationKey='task-budget:'+digest(['core-budget-operation-v1',scope.userId,scope.workspaceId,scope.taskId,stepId,expectedRevision]);
  const bindingDigest=digest(['core-budget-intent-v1',operationKey,step.action,day,selection.provider,selection.modelId,selection.estimatedCostMicroUsd]);
  return Object.freeze({status:'reservation_required',operationKey,bindingDigest,snapshotDigest:taskBudgetSnapshotDigest(state),scope,stepId,expectedRevision,action:step.action,day,
   provider:selection.provider,modelId:selection.modelId,estimatedCostMicroUsd:selection.estimatedCostMicroUsd,authorization:'not_granted'});
 }});
}
