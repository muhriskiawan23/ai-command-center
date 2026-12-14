// Offline server-side composition. Session authentication and the journal's
// scoped lookup must be supplied by trusted server code. Not a public endpoint,
// dispatch permit, reservation, or cross-workspace membership service.
import {createCoreContext} from '../src/core/contracts.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function createScopedTaskPlanning({journal,inspector,registry,readPolicyInputs,clock}={}){
  if(typeof journal?.read!=='function'||typeof inspector?.inspect!=='function'||typeof registry?.get!=='function'||
     typeof readPolicyInputs!=='function'||typeof clock!=='function')throw Error('invalid_planning_adapters');
  return Object.freeze({inspect(authenticatedSession,target){
    if(!id(authenticatedSession?.id))throw Error('authentication_required');
    if(!target||![target.workspaceId,target.taskId,target.stepId,target.requestId].every(id))throw Error('invalid_planning_target');
    // Deliberately ignore all caller-supplied state, identity, policy and budget.
    const scope=Object.freeze({userId:authenticatedSession.id,workspaceId:target.workspaceId,taskId:target.taskId});
    const {stepId,requestId}=target;
    const state=journal.read(scope);
    if(!state||state.taskId!==scope.taskId)throw Error('journal_not_found');
    if(state.version!==1||!Number.isSafeInteger(state.revision)||state.revision<0||!Array.isArray(state.steps))throw Error('invalid_journal_snapshot');
    const step=state.steps.find(s=>s.id===stepId);
    if(!step)return Object.freeze({scope,requestId,plan:Object.freeze({taskId:scope.taskId,expectedRevision:state.revision,stepId,status:'step_not_ready',selection:null})});
    if(!id(step.action)||!id(step.capability)||!step.action.startsWith(step.capability+'.'))throw Error('invalid_journal_step');
    // Evidence must correspond to the actual persisted workload, not a profile
    // chosen by the caller. The revision is advisory and must be rechecked at admission.
    const workload=Object.freeze({stepId,action:step.action,capability:step.capability,expectedRevision:state.revision});
    const input=readPolicyInputs(scope,workload);
    if(!input||typeof input!=='object')throw Error('policy_unavailable');
    const now=clock();
    const context=createCoreContext({principal:{kind:'user',subjectId:scope.userId},workspaceId:scope.workspaceId,taskId:scope.taskId,
      requestId,channel:input.channel,deadlineAt:input.deadlineAt,maxCostMicroUsd:input.maxCostMicroUsd,maxSteps:input.maxSteps},now);
    const plan=inspector.inspect({context,state,registry,now,stepId,allowedPermissions:input.allowedPermissions,
      candidates:input.candidates,remainingMicroUsd:input.remainingMicroUsd});
    return Object.freeze({scope,requestId,plan});
  }});
}
