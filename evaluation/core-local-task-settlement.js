// Offline evaluation only. A trusted verifier must establish independently
// measured usage for the exact operation and recorded run. No provider call,
// user-submitted receipt, execution permission or automatic retry.
import {createHash} from 'node:crypto';
import {createTaskJournal} from './core-task-journal.js';
import {readContextUsage} from './core-context-transport-proof.js';
import {settleProviderBudget} from '../src/provider-budget-pools.js';
import {normalizeTextUsageReceipt} from '../src/provider-usage-receipt.js';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
const counter='provider:openai:backup:text:global:micro-usd';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const safe=x=>Number.isSafeInteger(x)&&x>=0;
export function createLocalTaskSettlement(db,{verifyUsage,usageSalt,modelId,rateVersion,rates,fixtureOnlyAllowMissingDispatch=false}={}){
 if(typeof fixtureOnlyAllowMissingDispatch!=='boolean'||typeof verifyUsage!=='function'||typeof usageSalt!=='string'||!usageSalt||typeof modelId!=='string'||!modelId)throw Error('settlement_config_required');
 const pricing=createTaskBudgetPricing({rateVersion,rates});
 const inputRateMicroUsdPerMillion=pricing.input,outputRateMicroUsdPerMillion=pricing.output;
 const journal=createTaskJournal(db);
 const lookup=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?');
 const settled=db.prepare('SELECT 1 FROM core_task_budget_settlements WHERE operation_key=?');
 const completed=db.prepare('SELECT * FROM core_task_budget_completions WHERE operation_key=?');
 return Object.freeze({async settle(session,target){
  if(!id(session?.id))throw Error('authentication_required');
  if(!target||![target.workspaceId,target.taskId].every(id))throw Error('invalid_settlement_target');
  const scope=Object.freeze({userId:session.id,workspaceId:target.workspaceId,taskId:target.taskId});
  const keys=[scope.userId,scope.workspaceId,scope.taskId];
  const readState=state=>{
   const claim=lookup.get(...keys);
   if(!claim)throw Error('reservation_not_found');
   if(settled.get(claim.operation_key))throw Error('already_settled');
   const step=state.steps.find(s=>s.id===claim.step_id);
   // Deliberately restrict pilot to an exact successful start/finish pair.
   if(state.status!=='succeeded'||state.revision!==claim.expected_revision+2||step?.status!=='succeeded'||step.admissionRef!==claim.operation_key||!id(step.runId)||!id(step.receiptRef))throw Error('settlement_evidence_unavailable');
   const op='task-budget:'+hash(['core-budget-operation-v1',...keys,step.id,claim.expected_revision]);
   const binding=hash(['core-budget-intent-v1',op,step.action,claim.day,claim.provider,claim.model_id,claim.reserved_micro_usd]);
   if(claim.operation_key!==op||claim.binding_digest!==binding||claim.provider!=='openai'||claim.model_id!==modelId||!safe(claim.reserved_micro_usd)||claim.reserved_micro_usd<1)throw Error('invalid_reservation_binding');
   if(claim.rate_version!==pricing.rateVersion||claim.pricing_digest!==pricing.digest(binding))throw Error('pricing_binding_mismatch');
   const completion=completed.get(op);
   if(!completion||completion.run_id!==step.runId||completion.finish_revision!==state.revision||completion.outcome!=='succeeded'||typeof completion.evidence_digest!=='string'||!/^[a-f0-9]{64}$/.test(completion.evidence_digest)||step.receiptRef!=='completion:'+completion.evidence_digest)throw Error('completion_provenance_required');
   const contextUsage=readContextUsage(db,claim);
   if(contextUsage?.required&&(!contextUsage.evidence||completion.evidence_digest!==hash(['core-completion-v1',...keys,step.id,step.runId,state.revision-1,op,binding,claim.pricing_digest,claim.model_id,'succeeded','context:'+contextUsage.evidence.evidence_digest])))throw Error('context_receipt_unverified');
   // Require a durable dispatch intent by default. Only explicitly configured
   // offline legacy fixtures may omit it; an existing intent is always checked.
   const dispatch=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_local_openai_dispatches'").get()
    ?db.prepare('SELECT * FROM core_local_openai_dispatches WHERE operation_key=?').get(op)??null:null;
   if(!dispatch&&!fixtureOnlyAllowMissingDispatch)throw Error('dispatch_receipt_unverified');
   if(dispatch&&(!/^resp_[A-Za-z0-9_-]{1,250}$/.test(dispatch.response_id??'')||
      dispatch.run_id!==step.runId||dispatch.model_id!==claim.model_id||dispatch.binding_digest!==binding||
      dispatch.pricing_digest!==claim.pricing_digest||!safe(dispatch.input_bound)||dispatch.input_bound<1||
      !safe(dispatch.output_bound)||calculateProviderCostMicroUsd({inputTokens:dispatch.input_bound,outputTokens:dispatch.output_bound,inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion})>BigInt(claim.reserved_micro_usd)))
    throw Error('dispatch_receipt_unverified');
   return {claim,completion,runId:step.runId,receiptRef:step.receiptRef,revision:state.revision,state,contextUsage,dispatch};
  };
  const read=()=>journal.withSnapshot(scope,readState);
  const initial=read(),{claim,completion,runId,receiptRef}=initial;
  const binding=Object.freeze({scope,operationKey:claim.operation_key,bindingDigest:claim.binding_digest,rateVersion:claim.rate_version,pricingDigest:claim.pricing_digest,modelId,runId,receiptRef,completionDigest:completion.evidence_digest});
  const evidence=await verifyUsage(binding);
  if(evidence?.verified!==true||evidence.operationKey!==binding.operationKey||evidence.bindingDigest!==binding.bindingDigest||evidence.rateVersion!==binding.rateVersion||evidence.pricingDigest!==binding.pricingDigest||evidence.runId!==runId||evidence.receiptRef!==receiptRef||evidence.completionDigest!==binding.completionDigest)throw Error('usage_unverified');
  const usage=normalizeTextUsageReceipt(evidence.response,modelId);
  if(!usage||usage.requestId.length>256||!safe(evidence.inputBound)||!safe(evidence.outputBound)||usage.inputTokens>evidence.inputBound||usage.outputTokens>evidence.outputBound)throw Error('usage_unverified');
  const context=initial.contextUsage;
  if(context?.required&&(usage.requestId!==context.evidence.response_id||usage.inputTokens!==context.evidence.input_tokens||usage.outputTokens!==context.evidence.output_tokens||usage.totalTokens!==context.evidence.total_tokens||evidence.inputBound!==context.inputBound||evidence.outputBound!==context.outputBound))throw Error('context_receipt_unverified');
  const dispatch=initial.dispatch;
  if(dispatch&&(usage.requestId!==dispatch.response_id||evidence.inputBound!==dispatch.input_bound||evidence.outputBound!==dispatch.output_bound))throw Error('dispatch_receipt_unverified');
  const actual=Number(calculateProviderCostMicroUsd({inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion}));
  if(!safe(actual)||actual<1||actual>claim.reserved_micro_usd)throw Error('usage_outside_reservation');
  const requestDigest=hash(['openai',usage.requestId]),evidenceDigest=hash([binding.operationKey,binding.bindingDigest,binding.rateVersion,binding.pricingDigest,runId,receiptRef,binding.completionDigest,usage,actual]);
  const pool=counter+':pool:user',account=pool+':account:'+hash([claim.day,'user:'+scope.userId,usageSalt]);
  const receipt=Object.freeze({day:claim.day,keys:Object.freeze([counter,pool,account]),reserved:claim.reserved_micro_usd,marker:claim.receipt_marker});
  const snapshot=JSON.stringify(initial);let invoked=false;
  const adapter={prepare(sql){return {bind(...args){return {all(){
   if(invoked)throw Error('settlement_statement_repeated');invoked=true;
   // Replay the complete scoped lifecycle and verify the binding inside the
   // same write lock used for the counter and settlement mutations.
   return journal.withSnapshot(scope,state=>{
    if(JSON.stringify(readState(state))!==snapshot)throw Error('settlement_binding_changed');
    const results=db.prepare(sql).all(Object.fromEntries(args.map((v,i)=>['?'+(i+1),v])));
    if(results.length){
     const expected=new Set([...receipt.keys,receipt.marker]);
     if(results.length!==4||results.some(r=>!expected.delete(r.subject)||!safe(r.units)||(r.subject===receipt.marker?r.units!==0:r.units<actual))||expected.size)throw Error('invalid_settlement_result');
     db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(requestDigest,claim.day);
     db.prepare('INSERT INTO core_task_budget_settlements VALUES(?,?,?,?)').run(claim.operation_key,requestDigest,actual,evidenceDigest);
    }
    return {success:true,results};
   });
  }}}}}};
  const ok=await settleProviderBudget({DB:adapter},receipt,actual);
  if(!ok||!invoked)throw Error('settlement_unavailable');
  return Object.freeze({status:'settled',operationKey:claim.operation_key,actualMicroUsd:actual,authorization:'not_granted'});
 }});
}
