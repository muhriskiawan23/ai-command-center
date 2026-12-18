// Server-only measured Responses usage reader. No billing mutation or dispatch.
import {sha256Hex} from '../http.js';
import {createBoundedAgentTransport} from './openai-bounded-agent-transport.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sql=`SELECT p.project_ref AS project,p.model_id AS model,p.response_id AS responseId,p.correlation,p.request_digest AS requestDigest,
 c.proposal_digest AS proposalDigest,c.receipt_ref AS receiptRef,r.operation_key AS operationKey,r.pricing_digest AS pricingDigest,
 b.input_bound AS inputBound,b.output_bound AS outputBound,c.acceptance_digest AS acceptanceDigest,
 r.rate_version AS rateVersion,r.binding_digest AS budgetBindingDigest,o.binding_digest AS bindingDigest,o.observation_digest AS observationDigest,
 r.reserved_micro_usd AS reservedMicroUsd,i.quote_digest AS quoteDigest,h.hold_digest AS holdDigest
 FROM core_agent_response_pins p JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
 JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
 JOIN core_agent_effect_observations o USING(user_id,workspace_id,task_id,run_id)
 JOIN core_agent_commercial_intents i ON i.operation_key=r.operation_key AND i.user_id=c.user_id AND i.workspace_id=c.workspace_id AND i.task_id=c.task_id AND i.run_id=c.run_id
 JOIN core_agent_commercial_hold_pins h ON h.operation_key=i.operation_key
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.run_id=?
 AND c.accepted_at IS NOT NULL AND p.acceptance_digest=c.acceptance_digest AND c.observed_acceptance_digest=c.acceptance_digest
 AND c.observation_digest=o.observation_digest AND o.finalized_revision IS NULL AND o.observed_revision=j.revision
 AND o.receipt_ref=c.receipt_ref AND r.provider='openai' AND r.model_id=p.model_id
 AND b.operation_key=r.operation_key AND b.proposal_digest=c.proposal_digest AND i.proposal_digest=c.proposal_digest
 AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases z WHERE z.operation_key=r.operation_key)
 AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements z WHERE z.operation_key=r.operation_key) LIMIT 2`;
export function createCoreOpenAIUsageVerifier(env,{authorize,attestTariff,fetchImpl=fetch}={}){
 if(typeof authorize!=='function'||typeof attestTariff!=='function'||typeof env?.DB?.prepare!=='function')throw Error('agent_usage_unconfigured');
 const fields=['operationKey','budgetBindingDigest','pricingDigest','rateVersion','modelId','runId','receiptRef','proposalDigest','bindingDigest','observationDigest','acceptanceDigest','inputBound','outputBound'];
 return async input=>{
  try{
   const b=Object.freeze({...Object.fromEntries(fields.map(k=>[k,input?.[k]])),scope:Object.freeze({...input?.scope})});
   const keys=[b.scope.userId,b.scope.workspaceId,b.scope.taskId,b.runId];
   if(!keys.every(id)||!['budgetBindingDigest','pricingDigest','proposalDigest','bindingDigest','observationDigest','acceptanceDigest'].every(k=>hex(b[k])))return null;
   const read=async()=>{
    if(await authorize(b)!==true)return null;
    const q=await env.DB.prepare(sql).bind(...keys).all();
    const p=q?.success===true&&q.results?.length===1?q.results[0]:null;
    if(!p||p.model!==b.modelId||!fields.filter(k=>!['modelId','runId'].includes(k)).every(k=>p[k]===b[k])||!hex(p.quoteDigest)||!hex(p.holdDigest)||!Number.isSafeInteger(p.reservedMicroUsd)||p.reservedMicroUsd<1)return null;
    if(p.acceptanceDigest!==await sha256Hex(JSON.stringify(['agent-metered-acceptance-v1',b.proposalDigest,b.receiptRef,'openai',p.model,p.responseId])))return null;
    // Standard-text all-in pricing is a separate trusted server policy, never
    // inferred from a provider response or client-supplied boolean.
    if(await attestTariff(b,Object.freeze({...p}))!==true)return null;
    return p;
   };
   const pin=await read();if(!pin)return null;
   const transport=createBoundedAgentTransport(env,{fetchImpl,authorizeCount:async()=>false,claimDispatch:async()=>false,authorizeRead:async scope=>{
    const current=await read();return !!current&&JSON.stringify(current)===JSON.stringify(pin)&&Object.keys(scope).every(k=>scope[k]===pin[k]);
   }});
   const v=await transport.inspect(pin);
   if(v.status!=='completed'||!v.usage)return null;
   return Object.freeze({...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'completed',response:Object.freeze({id:v.responseId,model:pin.model,usage:Object.freeze({prompt_tokens:v.usage.inputTokens,completion_tokens:v.usage.outputTokens,total_tokens:v.usage.totalTokens})})});
  }catch{return null;}
 };
}
