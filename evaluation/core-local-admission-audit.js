// Read-only offline evaluation. A passing audit is never a start permit.
import {createHash,randomUUID} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {createTaskBudgetIntentInspector} from './core-task-budget-intent.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {recordLocalOpenAIDispatchIntent} from './core-local-openai-dispatch.js';
import {parseUsdMicro} from '../src/credit-metering.js';
import {providerPoolPlan,accountPoolPlan} from '../src/provider-budget-pools.js';
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function createAdmissionChecks(db,{registry,inspector,readPolicyInputs,clock,budgetEnv,lunaModelId,rateVersion,rates}={},journal){
 const env=Object.freeze({...budgetEnv,DB:undefined});
 if(env.BOR_TEXT_PROVIDER_POOLS_ENABLED!=='true'||env.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED!=='true'||typeof env.USAGE_SALT!=='string'||!env.USAGE_SALT)throw Error('audit_budget_config_required');
 const cap=parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT);
 if(cap<1n||cap>BigInt(Number.MAX_SAFE_INTEGER))throw Error('audit_budget_config_required');
 const total=Number(cap),pools=providerPoolPlan(env,'luna',total),account=pools&&accountPoolPlan(env,'luna','user',pools.user);
 if(!account)throw Error('audit_budget_config_required');
 const pricing=createTaskBudgetPricing({rateVersion,rates});
 const planning=createTaskBudgetIntentInspector({journal,inspector,registry,readPolicyInputs,clock});
 function check(intent){
  const result=(status,reason)=>Object.freeze({status,reason,taskId:intent.taskId??intent.scope.taskId,stepId:intent.stepId,expectedRevision:intent.expectedRevision,authorization:'not_granted'});
  if(intent.status!=='reservation_required')return result('blocked',intent.reason);
  if(intent.provider!=='openai'||intent.modelId!==lunaModelId)return result('blocked','provider_not_supported');
  const {scope,operationKey,bindingDigest,day,estimatedCostMicroUsd:units}=intent;
    const head=db.prepare('SELECT revision FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?').get(scope.userId,scope.workspaceId,scope.taskId);
    if(head?.revision!==intent.expectedRevision)return result('blocked','stale_revision');
    const row=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?').get(scope.userId,scope.workspaceId,scope.taskId);
    if(!row)return result('blocked','reservation_required');
    if(row.operation_key!==operationKey||row.binding_digest!==bindingDigest||row.expected_revision!==intent.expectedRevision||row.step_id!==intent.stepId||row.day!==day||row.provider!==intent.provider||row.model_id!==intent.modelId||row.reserved_micro_usd!==units||row.rate_version!==pricing.rateVersion||row.pricing_digest!==pricing.digest(bindingDigest))return result('blocked','reservation_binding_mismatch');
    if(db.prepare('SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?').get(operationKey))return result('blocked','already_settled');
    const accountKey=pool+':account:'+hash([day,'user:'+scope.userId,env.USAGE_SALT]);
    const keys=[global,pool,accountKey],prefix=global+':receipt:v2:',marker=row.receipt_marker;
    const nonce=typeof marker==='string'&&marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
    if(!nonce||marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',day,keys,units,nonce[1]]))return result('blocked','receipt_binding_mismatch');
    const caps=[total,pools.user,account.account,units];
    const read=db.prepare("SELECT CAST(units AS TEXT) AS units,typeof(units) AS kind FROM daily_usage WHERE day=? AND subject=?");
    for(const [i,key] of [...keys,marker].entries()){
     const r=read.get(day,key),n=Number(r?.units);
     if(r?.kind!=='integer'||!Number.isSafeInteger(n)||n<units||n>caps[i]||(i===3&&n!==units))return result('blocked','budget_counter_mismatch');
    }
    return result('review_required','reservation_consistent');
 }
 return Object.freeze({plan:(session,target)=>planning.inspect(session,target),check});
}
export function createLocalAdmissionAudit(db,config){
 const checks=createAdmissionChecks(db,config,createTaskJournal(db));
 return Object.freeze({inspect(session,target){
  const intent=checks.plan(session,target);
  db.exec('BEGIN');
  try{const out=checks.check(intent);db.exec('COMMIT');return out;}
  catch(e){db.exec('ROLLBACK');throw e;}
 }});
}
// Local recorded start only. Recompute policy against the locked journal state
// and counters; no async verifier, network request or dispatch authorization.
export function createLocalReservedStart(db,config){
 const fixedConfig=Object.freeze({...config,budgetEnv:Object.freeze({...config?.budgetEnv}),rates:Object.freeze([...(config?.rates??[])])});
 const dispatchEvidence=config?.dispatchEvidence && Object.freeze({...config.dispatchEvidence});
 const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
 return Object.freeze({record(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId,target.stepId,target.requestId].every(id)||!Number.isSafeInteger(target.expectedRevision)||target.expectedRevision<0||target.expectedRevision>510)throw Error('invalid_budget_target');
  const scope=Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId});
  const fixed=Object.freeze({workspaceId:scope.workspaceId,taskId:scope.taskId,stepId:target.stepId,requestId:target.requestId,expectedRevision:target.expectedRevision});
  const op='task-budget:'+hash(['core-budget-operation-v1',scope.userId,scope.workspaceId,scope.taskId,fixed.stepId,fixed.expectedRevision]);
  let correlation;
  const journal=createTaskJournal(db,{localReservedStartGuard(s,state,event){
   const snapshot={read(q){if(q.userId!==s.userId||q.workspaceId!==s.workspaceId||q.taskId!==s.taskId)throw Error('journal_scope_mismatch');return state;}};
   const checks=createAdmissionChecks(db,fixedConfig,snapshot);
   const intent=checks.plan({id:s.userId},fixed),audit=checks.check(intent);
   if(audit.status!=='review_required'||intent.operationKey!==event.admissionRef)throw Error('reserved_start_blocked:'+audit.reason);
   if(dispatchEvidence){
    const claim=db.prepare('SELECT * FROM core_task_budget_reservations WHERE operation_key=?').get(event.admissionRef);
    correlation=recordLocalOpenAIDispatchIntent(db,intent,event,claim,dispatchEvidence,fixedConfig.rates);
   }
   return true;
  }});
  const next=journal.appendReservedStart(scope,'start:'+randomUUID(),{taskId:scope.taskId,expectedRevision:fixed.expectedRevision,type:'start',stepId:fixed.stepId,runId:'run:'+randomUUID(),admissionRef:op});
  return Object.freeze({status:'start_recorded',taskId:scope.taskId,revision:next.revision,authorization:'not_granted',
   ...(correlation && {dispatchCorrelation:correlation})});
 }});
}
