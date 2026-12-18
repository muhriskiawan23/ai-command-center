// Offline independent usage reader. No live credentials, default fetch or
// authority to settle by itself. Only standard text fixture tariff is allowed.
import {createHash} from 'node:crypto';
import {readBoundedResponseText} from '../src/http.js';
import {agentMeteredAcceptanceDigest} from './core-d1-agent-metered.js';
import {normalizeTextUsageReceipt} from '../src/provider-usage-receipt.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function createSyntheticPinnedResponsesUsage(db,{rehearsal,projectRef,modelId,rateVersion,fetchImpl}={}){
 if(rehearsal!==true||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(projectRef??'')||!id(modelId)||!id(rateVersion)||typeof fetchImpl!=='function')throw Error('responses_usage_config_required');
 return async function verifyUsage(b){
  const keys=[b?.scope?.userId,b?.scope?.workspaceId,b?.scope?.taskId,b?.runId];
  if(!keys.every(id)||b.modelId!==modelId||b.rateVersion!==rateVersion||!hex(b.proposalDigest)||!hex(b.acceptanceDigest)||
   !hex(b.pricingDigest)||!hex(b.budgetBindingDigest)||!hex(b.observationDigest)||!hex(b.bindingDigest)||!id(b.receiptRef)||
   !/^task-budget:[a-f0-9]{64}$/.test(b.operationKey??'')||!Number.isSafeInteger(b.inputBound)||b.inputBound<1||
   !Number.isSafeInteger(b.outputBound)||b.outputBound<0)return null;
  const args=[...keys,projectRef,modelId,b.proposalDigest,b.acceptanceDigest,b.receiptRef,b.operationKey,b.pricingDigest,b.budgetBindingDigest,rateVersion,b.inputBound,b.outputBound];
  const read=async()=>{
   const result=await db.prepare(`SELECT p.response_id,p.correlation,p.request_digest,p.acceptance_digest
    FROM core_agent_response_pins p JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
    JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
    JOIN core_agent_budget_bindings m USING(user_id,workspace_id,task_id)
    WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.run_id=?
    AND p.project_ref=? AND p.model_id=? AND c.proposal_digest=? AND c.acceptance_digest=? AND c.receipt_ref=?
    AND c.accepted_at IS NOT NULL AND p.acceptance_digest=c.acceptance_digest
    AND r.operation_key=? AND r.pricing_digest=? AND r.binding_digest=? AND r.rate_version=? AND r.model_id=p.model_id AND r.provider='openai'
    AND m.operation_key=r.operation_key AND m.proposal_digest=c.proposal_digest AND m.input_bound=? AND m.output_bound=?`).bind(...args).all();
   const row=result?.results?.length===1?result.results[0]:null;
   if(!row||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(row.response_id)||!hex(row.request_digest)||
    row.correlation!==hash(['bor-agent-responses-v1',b.proposalDigest,b.receiptRef,b.operationKey,b.pricingDigest])||
    agentMeteredAcceptanceDigest(b.proposalDigest,b.receiptRef,modelId,row.response_id)!==row.acceptance_digest)return null;
   return row;
  };
  try{
   const before=await read();if(!before)return null;
   const res=await fetchImpl('https://api.openai.com/v1/responses/'+before.response_id,{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'OpenAI-Project':projectRef,Accept:'application/json'}});
   if(res.status!==200||res.redirected||res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'){await res.body?.cancel().catch(()=>{});return null;}
   const v=JSON.parse(await readBoundedResponseText(res,131072));
   if(v?.object!=='response'||v.id!==before.response_id||v.model!==modelId||v.status!=='completed'||v.service_tier!=='default'||
    v.metadata?.bor_dispatch_correlation!==before.correlation||!Array.isArray(v.tools)||v.tools.length!==0||
    !Array.isArray(v.output)||v.output.length<1||v.output.some(x=>!['message','reasoning'].includes(x?.type)))return null;
   const response={id:v.id,model:v.model,usage:{prompt_tokens:v.usage?.input_tokens,completion_tokens:v.usage?.output_tokens,total_tokens:v.usage?.total_tokens}};
   const u=normalizeTextUsageReceipt(response,modelId);
   if(!u||u.inputTokens>b.inputBound||u.outputTokens>b.outputBound)return null;
   const after=await read();if(!after||JSON.stringify(before)!==JSON.stringify(after))return null;
   // allIn is a synthetic tariff assertion only; real rates and billing semantics
   // need separate production attestation. Never project provider output bytes.
   return Object.freeze({...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'completed',response:Object.freeze({...response,usage:Object.freeze(response.usage)})});
  }catch{return null;}
 };
}
