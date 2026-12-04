// Read-only offline evaluation. A passing audit is never a start permit.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {createTaskBudgetIntentInspector} from './core-task-budget-intent.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {parseUsdMicro} from '../src/credit-metering.js';
import {providerPoolPlan,accountPoolPlan} from '../src/provider-budget-pools.js';
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function createLocalAdmissionAudit(db,{registry,inspector,readPolicyInputs,clock,budgetEnv,lunaModelId,rateVersion,rates}={}){
 const env=Object.freeze({...budgetEnv,DB:undefined});
 if(env.BOR_TEXT_PROVIDER_POOLS_ENABLED!=='true'||env.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED!=='true'||typeof env.USAGE_SALT!=='string'||!env.USAGE_SALT)throw Error('audit_budget_config_required');
 const cap=parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT);
 if(cap<1n||cap>BigInt(Number.MAX_SAFE_INTEGER))throw Error('audit_budget_config_required');
 const total=Number(cap),pools=providerPoolPlan(env,'luna',total),account=pools&&accountPoolPlan(env,'luna','user',pools.user);
 if(!account)throw Error('audit_budget_config_required');
 const journal=createTaskJournal(db),pricing=createTaskBudgetPricing({rateVersion,rates});
 const planning=createTaskBudgetIntentInspector({journal,inspector,registry,readPolicyInputs,clock});
 return Object.freeze({inspect(session,target){
  const intent=planning.inspect(session,target);
  const result=(status,reason)=>Object.freeze({status,reason,taskId:intent.taskId??intent.scope.taskId,stepId:intent.stepId,expectedRevision:intent.expectedRevision,authorization:'not_granted'});
  if(intent.status!=='reservation_required')return result('blocked',intent.reason);
  if(intent.provider!=='openai'||intent.modelId!==lunaModelId)return result('blocked','provider_not_supported');
  const {scope,operationKey,bindingDigest,day,estimatedCostMicroUsd:units}=intent;
  // Snapshot the journal and budget rows together; policy was read above.
  db.exec('BEGIN');
  try{
   const inspect=()=>{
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
   };
   const out=inspect();db.exec('COMMIT');return out;
  }catch(e){db.exec('ROLLBACK');throw e;}
 }});
}
