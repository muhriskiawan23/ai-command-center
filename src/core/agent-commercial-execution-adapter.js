// Compose the existing bounded adapter with the canonical commercial hold reader.
// Server-only: the caller must supply the existing authenticated lifecycle and
// its atomic, single-use claim callback. No route, billing writes or retries.
import {sha256Hex} from '../http.js';
import {createCoreOpenAIAgentAdapter} from './openai-agent-lifecycle-adapter.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const digest=x=>sha256Hex(JSON.stringify(x));
const query=`SELECT c.acceptance_digest AS acceptanceDigest,c.claimed_at AS claimedAt,c.accepted_at AS acceptedAt,
 p.project_ref AS projectRef,p.model_id AS modelId,p.response_id AS responseId,p.correlation,p.request_digest AS requestDigest,
 h.invoice_id AS invoiceId,h.hold_digest AS holdDigest,i.request_id AS requestId,i.quote_digest AS quoteDigest
 FROM core_agent_external_claims c JOIN core_task_budget_reservations r USING(user_id,workspace_id,task_id)
 JOIN core_agent_budget_bindings b USING(user_id,workspace_id,task_id)
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 JOIN core_action_approvals a ON a.user_id=c.user_id AND a.workspace_id=c.workspace_id AND a.task_id=c.task_id AND a.approval_id=b.approval_id
 JOIN core_agent_commercial_intents i ON i.operation_key=r.operation_key AND i.user_id=c.user_id AND i.workspace_id=c.workspace_id AND i.task_id=c.task_id AND i.run_id=c.run_id
 JOIN core_agent_commercial_hold_pins h ON h.operation_key=i.operation_key
 LEFT JOIN core_agent_response_pins p USING(user_id,workspace_id,task_id,run_id)
 WHERE c.user_id=? AND c.workspace_id=? AND c.task_id=? AND c.run_id=? AND c.adapter_id=? AND c.proposal_digest=? AND c.receipt_ref=?
 AND r.operation_key=? AND r.binding_digest=? AND r.pricing_digest=? AND r.model_id=? AND r.rate_version=? AND r.reserved_micro_usd=? AND r.day=? AND r.provider='openai'
 AND b.operation_key=r.operation_key AND b.proposal_digest=c.proposal_digest AND b.approval_id=? AND b.input_bound=? AND b.output_bound=?
 AND i.proposal_digest=c.proposal_digest AND j.revision=? AND j.revision=r.expected_revision+1
 AND a.proposal_digest=c.proposal_digest AND a.consumed_at IS NOT NULL AND a.consumed_at<=? AND a.expires_at>? AND c.claimed_at>=a.consumed_at AND c.claimed_at<=?
 AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=c.user_id AND s.token_hash=? AND s.created_at<=? AND s.expires_at>?)
 AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases z WHERE z.operation_key=r.operation_key)
 AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements z WHERE z.operation_key=r.operation_key)
 AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents z WHERE z.operation_key=r.operation_key)
 AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_cancel_intents z WHERE z.operation_key=r.operation_key)
 AND NOT EXISTS(SELECT 1 FROM core_agent_effect_observations z WHERE z.user_id=c.user_id AND z.workspace_id=c.workspace_id AND z.task_id=c.task_id AND z.run_id=c.run_id)
 LIMIT 2`;
export function createCommercialOpenAIAgentAdapter(env,{auth,action,adapterId,tariff,authorize,fetchImpl=fetch,clock=Date.now,verifyHold=async req=>(await import('./agent-commercial-hold-verifier.js')).createCommercialAgentHoldVerifier(env,{clock})(req)}={}){
 const owner=auth?.session?.id,sessionHash=auth?.sessionHash,model=env?.BOR_OPENAI_BOUNDED_RESPONSES_MODEL;
 const {version,inputRate,outputRate}=tariff??{};
 const app=env?.DB,commercialBinding=env?.DANA_COMMERCIAL_DB,project=env?.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT;
 const enabled=()=>env?.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED==='true'&&env.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID===owner&&env.DB===app&&env.DANA_COMMERCIAL_DB===commercialBinding&&env.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT===project&&auth?.session?.id===owner&&auth?.sessionHash===sessionHash&&env.BOR_OPENAI_BOUNDED_RESPONSES_MODEL===model;
 if(!/^\d{6,64}$/.test(owner??'')||!hex(sessionHash)||!id(action)||!id(adapterId)||!id(version)||tariff?.model!==model||!pos(inputRate)||!pos(outputRate)||typeof authorize!=='function'||typeof verifyHold!=='function'||typeof clock!=='function'||!env?.DB?.prepare)throw Error('agent_commercial_adapter_unconfigured');
 async function read(r,phase){
  try{
   const b=r.budget,now=clock();
   if(!enabled()||r.scope?.userId!==owner||![r.scope.workspaceId,r.scope.taskId,r.runId,r.approvalId].every(id)||r.action!==action||r.adapterId!==adapterId||!hex(r.bindingDigest)||!hex(r.proposalDigest)||!hex(b?.budgetBindingDigest)||!hex(b?.pricingDigest)||!/^task-budget:[a-f0-9]{64}$/.test(b?.operationKey??'')||!/^external:[a-f0-9]{64}$/.test(r.receiptRef??'')||b.modelId!==model||b.rateVersion!==version||!pos(b.inputBound)||b.inputBound>16384||!pos(b.outputBound)||b.outputBound>4096||!pos(b.reservedMicroUsd)||b.reservedMicroUsd>2000000||!pos(now)||b.day!==new Date(now).toISOString().slice(0,10)||!pos(r.expectedRevision))return null;
   const cost=(BigInt(b.inputBound)*BigInt(inputRate)+BigInt(b.outputBound)*BigInt(outputRate)+999999n)/1000000n;
   if(cost!==BigInt(b.reservedMicroUsd)||b.pricingDigest!==await digest(['core-task-pricing-v1',b.budgetBindingDigest,version,String(inputRate),String(outputRate)])||await authorize(r)!==true)return null;
   const quote=JSON.stringify({provider:'openai-responses',model,version,modality:'text',inputBound:b.inputBound,outputBound:b.outputBound,maxUnitsCost:b.reservedMicroUsd,inputMicroUsdPerMillion:inputRate,outputMicroUsdPerMillion:outputRate,operationKey:b.operationKey,proposalDigest:r.proposalDigest,pricingDigest:b.pricingDigest});
   const requestId='agent:'+await digest(['commercial-agent-request-v1',b.operationKey]);
   const args=[owner,r.scope.workspaceId,r.scope.taskId,r.runId,adapterId,r.proposalDigest,r.receiptRef,b.operationKey,b.budgetBindingDigest,b.pricingDigest,model,version,b.reservedMicroUsd,b.day,r.approvalId,b.inputBound,b.outputBound,r.expectedRevision,now,now,now,sessionHash,Math.floor(now/1000),Math.floor(now/1000)];
   const find=async()=>{const q=await env.DB.prepare(query).bind(...args).all();return q?.success===true&&q.results?.length===1?q.results[0]:null;};
   const row=await find();
   if(!row||row.requestId!==requestId||row.quoteDigest!==await digest(quote)||!hex(row.holdDigest)||!id(row.invoiceId))return null;
   if(phase==='send'?(row.acceptanceDigest!==null||row.acceptedAt!==null||row.responseId!==null):(!hex(r.acceptanceDigest)||row.acceptanceDigest!==r.acceptanceDigest||!pos(row.acceptedAt)||row.acceptedAt<row.claimedAt||!row.responseId))return null;
   if(await verifyHold({requestId,userId:owner,invoiceId:row.invoiceId,holdDigest:row.holdDigest,quote,now})!==true||!enabled()||await authorize(r)!==true)return null;
   const end=clock();if(end<now||end-now>60000)return null;
   args[18]=end;args[19]=end;args[20]=end;args[22]=Math.floor(end/1000);args[23]=Math.floor(end/1000);
   const current=await find();return current&&JSON.stringify(current)===JSON.stringify(row)&&enabled()?row:null;
  }catch{return null;}
 }
 const inner=createCoreOpenAIAgentAdapter(env,{action,adapterId,clock,fetchImpl,authorizeCount:async r=>!!await read(r,'send'),authorizeRead:async r=>!!await read(r,'read'),readPin:async r=>read(r,'read')});
 return Object.freeze({action,adapterId,responseProject:inner.responseProject,async invoke(r){
  if(typeof r?.recheckBeforeSend!=='function')throw Error('agent_commercial_claim_required');
  return inner.invoke(Object.freeze({...r,recheckBeforeSend:async()=>!!await read(r,'send')&&await r.recheckBeforeSend()===true&&enabled()}));
 },verify:inner.verify});
}
