// Offline synthetic operator recovery worker. Never import into the deployed
// application entrypoint. No HTTP route, cron, provider client or external call.
import {inspectMixedCoreTask,recoverMixedCoreStep} from './billing-core-mixed-offline.js';
import {inspectJournaledSettlement} from './billing-provider-settlement-offline.js';
import {inspectTypedSettlement} from './billing-typed-settlement-offline.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const actor=x=>typeof x==='string'&&x.trim().length>0&&x.length<=255&&!/[\u0000-\u001f]/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER-2;
const modalities=new Set(['text','image','voice','embedding','tool','external']);
const safe=x=>Object.freeze({
 ...x,synthetic:true,providerInvoked:false,retryAllowed:false,
 automaticRecoveryAuthorized:false,financialActionAuthorized:false,
 providerInvoiceVerified:false,liveExecutionAuthorized:false
});
const stateOf=x=>typeof x?.state==='string'?x.state:x?.status;
function parseScope(input){
 const {operatorId,userId,workspaceId,taskId,stepId}=input??{};
 if(!actor(operatorId)||![userId,workspaceId,taskId,stepId].every(id))throw TypeError('invalid recovery operator scope');
 return {operatorId,scope:Object.freeze({userId,workspaceId,taskId,stepId})};
}

// The authorization callback must be server-owned and re-check the operator's
// current authority for the exact action and tenant/task/step scope.
export function createSyntheticCoreRecoveryWorker({db,authorizeOperator,clock=Date.now}={}){
 if(!db?.prepare||typeof authorizeOperator!=='function'||typeof clock!=='function')
  throw Error('synthetic_recovery_worker_config_required');
 async function permitted(operatorId,action,scope){
  try{return await authorizeOperator(Object.freeze({operatorId,action,scope}))===true;}catch{return false;}
 }
 async function loadAttempt(scope){
  const row=await db.prepare(`SELECT request_id,modality FROM billing_core_all_steps
   WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?`)
   .bind(scope.userId,scope.workspaceId,scope.taskId,scope.stepId).first();
  if(!row)return null;
  if(typeof row.request_id!=='string'||!row.request_id||!modalities.has(row.modality))
   throw Error('invalid recovery ledger binding');
  const attempt=row.modality==='text'
   ?await inspectJournaledSettlement(db,{userId:scope.userId,requestId:row.request_id})
   :await inspectTypedSettlement(db,{userId:scope.userId,requestId:row.request_id});
  return Object.freeze({modality:row.modality,attempt});
 }
 return Object.freeze({
  async inspect(input){
   const {operatorId,scope}=parseScope(input);
   if(!await permitted(operatorId,'inspect',scope))return safe({status:'denied'});
   const [task,attempt]=await Promise.all([
    inspectMixedCoreTask(db,{userId:scope.userId,workspaceId:scope.workspaceId,taskId:scope.taskId}),
    loadAttempt(scope)
   ]);
   if(!attempt)return safe({status:task.status==='not_found'?'not_found':'step_not_found'});
   if(!await permitted(operatorId,'inspect',scope))return safe({status:'authorization_revoked'});
   return safe({status:'snapshot',task,modality:attempt.modality,attempt:attempt.attempt});
  },
  async recover(input){
   const {operatorId,scope}=parseScope(input),action=input?.action;
   if(!['settle_measured','cancel_undispatched'].includes(action))return safe({status:'action_not_allowed'});
   if(!await permitted(operatorId,action,scope))return safe({status:'denied'});
   const before=await loadAttempt(scope);
   if(!before)return safe({status:'not_found'});
   const current=stateOf(before.attempt);
   if(current==='unknown_pending')return safe({status:'held_unknown_outcome',modality:before.modality,before:before.attempt});
   if(current==='inconsistent')return safe({status:'held_inconsistent',modality:before.modality,before:before.attempt});
   if(current==='settled'||current==='cancelled')return safe({status:'already_terminal',modality:before.modality,before:before.attempt});
   const expected=action==='settle_measured'?'measured_pending':'undispatched';
   if(current!==expected)return safe({status:'action_state_mismatch',modality:before.modality,before:before.attempt});
   let nowMs;
   try{nowMs=clock();}catch{return safe({status:'clock_unavailable'});}
   if(!time(nowMs))return safe({status:'clock_unavailable'});
   if(!await permitted(operatorId,action,scope))return safe({status:'authorization_revoked'});
   const recovery=await recoverMixedCoreStep(db,{
    userId:scope.userId,workspaceId:scope.workspaceId,taskId:scope.taskId,stepId:scope.stepId,
    nowMs,cancelUndispatched:action==='cancel_undispatched'
   });
   if(!await permitted(operatorId,'inspect',scope))
    return safe({status:'recovery_committed_readback_unavailable',action,modality:before.modality});
   const [after,task]=await Promise.all([
    loadAttempt(scope),
    inspectMixedCoreTask(db,{userId:scope.userId,workspaceId:scope.workspaceId,taskId:scope.taskId})
   ]);
   const terminal=action==='settle_measured'?'settled':'cancelled';
   const confirmed=!!after&&stateOf(after.attempt)===terminal&&after.attempt.consistent===true;
   return safe({
    status:confirmed?'recovered':'reconciliation_required',action,modality:before.modality,
    before:before.attempt,recovery,after:after?.attempt??null,task
   });
  }
 });
}
