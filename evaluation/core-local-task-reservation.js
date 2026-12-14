// Offline SQLite evaluation only. One outstanding reservation per task, no
// provider calls, settlement, automatic retry, or dispatch authorization.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {assertJournalBudgetQuote} from './core-budget-journal-policy.js';
import {createTaskBudgetIntentInspector,taskBudgetSnapshotDigest} from './core-task-budget-intent.js';
import {reserveProviderBudget} from '../src/provider-budget-pools.js';
import {parseUsdMicro} from '../src/credit-metering.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
const counter='provider:openai:backup:text:global:micro-usd';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const modelId=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(x);
export function createLocalTaskReservation(db,{registry,inspector,readPolicyInputs,clock,budgetEnv,lunaModelId,rateVersion,rates}={}){
 if(!modelId(lunaModelId)||typeof clock!=='function'||budgetEnv?.BOR_TEXT_PROVIDER_POOLS_ENABLED!=='true'||budgetEnv?.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED!=='true')throw Error('local_reservation_config_required');
 // Trusted, reviewed server settings only. No caller-selected counter or cap.
 const env=Object.freeze({...budgetEnv,DB:undefined});
 const cap=parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT);
 if(cap<1n||cap>BigInt(Number.MAX_SAFE_INTEGER))throw Error('invalid_local_budget_cap');
 const total=Number(cap),journal=createTaskJournal(db),pricing=createTaskBudgetPricing({rateVersion,rates});
 const intentInspector=createTaskBudgetIntentInspector({journal,registry,inspector,readPolicyInputs,clock});
 return Object.freeze({async reserve(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  const subject=Object.freeze({id:session.id});
  const fixed=Object.freeze({workspaceId:target?.workspaceId,taskId:target?.taskId,stepId:target?.stepId,requestId:target?.requestId,expectedRevision:target?.expectedRevision});
  const intent=intentInspector.inspect(subject,fixed);
  if(intent.status!=='reservation_required')return intent;
  if(intent.provider!=='openai'||intent.modelId!==lunaModelId)throw Error('local_provider_not_supported');
  const pricingDigest=pricing.digest(intent.bindingDigest);
  const scope=[intent.scope.userId,intent.scope.workspaceId,intent.scope.taskId];
  const lookup=db.prepare('SELECT operation_key,binding_digest,rate_version,pricing_digest FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?');
  let invoked=false;
  // Adapt the existing pooled SQL to a single synchronous local transaction.
  // All async hashing occurs before this callback. No await inside BEGIN.
  const adapter={prepare(sql){return {bind(...args){return {all(){
   if(invoked)throw Error('local_reservation_repeated_statement');invoked=true;
   const current=intentInspector.inspect(subject,fixed);
   if(current.status!=='reservation_required'||current.operationKey!==intent.operationKey||current.bindingDigest!==intent.bindingDigest)throw Error('reservation_intent_changed');
   if(current.snapshotDigest!==intent.snapshotDigest)throw Error('reservation_snapshot_changed');
   const [global,units,limit,pool,,account,,protect,day,,,,,marker,tracked]=args;
   if(args.length!==15||global!==counter||units!==intent.estimatedCostMicroUsd||limit!==total||pool!==counter+':pool:user'||account!==pool+':account:'+createHash('sha256').update(JSON.stringify([day,'user:'+subject.id,env.USAGE_SALT])).digest('hex')||protect!==1||day!==intent.day||tracked!==1||!marker?.startsWith(counter+':receipt:v2:'))throw Error('unexpected_reservation_statement');
   return journal.withSnapshot(intent.scope,state=>{
    if(state.revision!==intent.expectedRevision)throw Error('stale_revision');
    if(taskBudgetSnapshotDigest(state)!==intent.snapshotDigest)throw Error('reservation_snapshot_changed');
    const policyCost=assertJournalBudgetQuote(db,scope,state,intent.stepId,units);
    const prior=lookup.get(...scope);
    if(prior)throw Error(prior.operation_key===intent.operationKey&&prior.binding_digest===intent.bindingDigest&&prior.rate_version===pricing.rateVersion&&prior.pricing_digest===pricingDigest?'reservation_already_recorded':'reservation_conflict');
    const results=db.prepare(sql).all(Object.fromEntries(args.map((value,i)=>['?'+(i+1),value])));
    if(results.length){
     const expected=new Set([global,pool,account,marker]);
     if(expected.size!==4||results.length!==4||results.some(r=>!expected.delete(r.subject)||!Number.isSafeInteger(r.units)||r.units<units||(r.subject===marker&&r.units!==units))||expected.size)throw Error('invalid_reservation_result');
     db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...scope,intent.stepId,intent.expectedRevision,intent.operationKey,intent.bindingDigest,day,intent.provider,intent.modelId,units,marker,pricing.rateVersion,pricingDigest);
     // Older evaluation fixtures lack this additive table. Never fabricate a historical pin.
     if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_task_budget_account_pins'").get()){
      const inserted=db.prepare('INSERT INTO core_task_budget_account_pins VALUES(?,?)').run(intent.operationKey,account);
      const saved=db.prepare('SELECT account_subject FROM core_task_budget_account_pins WHERE operation_key=?').get(intent.operationKey);
      if(inserted.changes!==1||saved?.account_subject!==account)throw Error('reservation_account_pin_changed');
     }
    }
    if(assertJournalBudgetQuote(db,scope,state,intent.stepId,units)!==policyCost)throw Error('journal_budget_policy_changed');
    return {success:true,results};
   });
  }}}}}};
  const result=await reserveProviderBudget({...env,DB:adapter},intent.day,'luna',counter,intent.estimatedCostMicroUsd,total,'user','user:'+subject.id,true);
  if(result===null)return Object.freeze({status:'budget_denied',authorization:'not_granted'});
  if(!invoked||!result?.receipt)throw Error('reservation_confirmation_unavailable');
  // Metadata only. No receipt exposed to caller and no start event created.
  return Object.freeze({status:'reserved',operationKey:intent.operationKey,expectedRevision:intent.expectedRevision,authorization:'not_granted'});
 }});
}
