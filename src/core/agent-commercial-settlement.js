// Server-only measured settlement coordinator. No dispatch or task completion.
// Immutable evidence allows a debit to be reconciled without charging twice.
// The existing commercial ledger triggers perform the debit atomically.
import {sha256Hex} from '../http.js';
import {calculateProviderCostMicroUsd} from '../credit-metering.js';
import {normalizeTextUsageReceipt} from '../provider-usage-receipt.js';
import {getDanaCommercialAccountContext} from '../dana-commercial-notify-runtime.js';
import {createCoreOpenAIUsageVerifier} from './openai-agent-usage.js';
import {createCommercialAgentHoldVerifier} from './agent-commercial-hold-verifier.js';
const hash=x=>sha256Hex(JSON.stringify(x));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const write=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const result=status=>Object.freeze({status,dispatchAuthorized:false,commercialEntitlement:false,taskFinalized:false});
export function createCommercialAgentSettlement(env,{tariff,authorize,clock=Date.now,fetchImpl=fetch}={}){
 const app=env?.DB,commercialBinding=env?.DANA_COMMERCIAL_DB,ownerPilot=env?.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID;
 const projectRef=env?.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT;
 const {model,version,inputRate,outputRate}=tariff??{};
 const enabled=()=>env?.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED==='true'&&env.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.DB===app&&env.DANA_COMMERCIAL_DB===commercialBinding&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID===ownerPilot&&env.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT===projectRef&&env.BOR_OPENAI_BOUNDED_RESPONSES_MODEL===model;
 if(!app?.prepare||!app?.batch||!/^\d{6,64}$/.test(ownerPilot??'')||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(projectRef??'')||!id(model)||!id(version)||!positive(inputRate)||!positive(outputRate)||typeof authorize!=='function'||typeof clock!=='function'||typeof fetchImpl!=='function')throw Error('commercial_agent_settlement_unconfigured');
 const verifyHold=createCommercialAgentHoldVerifier(env,{clock});
 return Object.freeze({async settle(auth,target){
  const owner=auth?.session?.id,token=auth?.sessionHash,op=target?.operationKey;
  if(!enabled()||owner!==ownerPilot||!hex(token)||!/^task-budget:[a-f0-9]{64}$/.test(op??'')||![target?.workspaceId,target?.taskId,target?.runId].every(id)||!hex(target?.proposalDigest))return result('review_required');
  const approved=Object.freeze({workspaceId:target.workspaceId,taskId:target.taskId,runId:target.runId,proposalDigest:target.proposalDigest,operationKey:op});
  const current=()=>enabled()&&auth?.session?.id===owner&&auth?.sessionHash===token;
  const authorized=async()=>current()&&await authorize(auth,approved)===true&&current();
  const read=async()=>{if(!await authorized())return null;const at=clock();if(!positive(at))return null;return first(app,`SELECT i.*,h.invoice_id,h.hold_digest,p.response_id,p.model_id,p.correlation,p.request_digest,p.acceptance_digest,c.receipt_ref,
     r.pricing_digest,r.rate_version,r.reserved_micro_usd,r.binding_digest AS budget_binding_digest,m.input_bound,m.output_bound,o.binding_digest AS observation_binding_digest,o.observation_digest
   FROM core_agent_commercial_intents i JOIN core_agent_commercial_hold_pins h USING(operation_key)
   JOIN core_agent_response_pins p ON p.user_id=i.user_id AND p.workspace_id=i.workspace_id AND p.task_id=i.task_id AND p.run_id=i.run_id
   JOIN core_agent_external_claims c ON c.user_id=i.user_id AND c.workspace_id=i.workspace_id AND c.task_id=i.task_id AND c.run_id=i.run_id
   JOIN core_task_budget_reservations r ON r.operation_key=i.operation_key AND r.user_id=i.user_id AND r.workspace_id=i.workspace_id AND r.task_id=i.task_id
   JOIN core_agent_budget_bindings m ON m.operation_key=r.operation_key
   JOIN core_agent_effect_observations o ON o.user_id=i.user_id AND o.workspace_id=i.workspace_id AND o.task_id=i.task_id AND o.run_id=i.run_id
   JOIN core_task_journals j ON j.user_id=i.user_id AND j.workspace_id=i.workspace_id AND j.task_id=i.task_id
   WHERE i.operation_key=? AND i.user_id=? AND i.workspace_id=? AND i.task_id=? AND i.run_id=? AND i.proposal_digest=?
   AND p.project_ref=? AND p.model_id=r.model_id AND r.provider='openai' AND c.proposal_digest=i.proposal_digest AND m.proposal_digest=i.proposal_digest
   AND c.accepted_at IS NOT NULL AND p.acceptance_digest=c.acceptance_digest
   AND c.observed_acceptance_digest=c.acceptance_digest AND c.observation_digest=o.observation_digest AND o.receipt_ref=c.receipt_ref
   AND o.finalized_revision IS NULL AND o.observed_revision=j.revision
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases z WHERE z.operation_key=i.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_cancel_intents z WHERE z.operation_key=i.operation_key)
   AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements z WHERE z.operation_key=i.operation_key)
   AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=i.user_id AND s.token_hash=? AND s.created_at<=? AND s.expires_at>?)`,op,owner,approved.workspaceId,approved.taskId,approved.runId,approved.proposalDigest,projectRef,token,Math.floor(at/1000),Math.floor(at/1000));};
  try{
   if(!await authorized())return result('review_required');
   const {db:commercial}=await getDanaCommercialAccountContext(env);
   if(commercial!==commercialBinding||!await authorized())return result('review_required');
   const row=await read();if(!row||!hex(row.request_digest)||row.correlation!==await hash(['bor-agent-responses-v1',row.proposal_digest,row.receipt_ref,op,row.pricing_digest])||
    row.acceptance_digest!==await hash(['agent-metered-acceptance-v1',row.proposal_digest,row.receipt_ref,'openai',row.model_id,row.response_id]))return result('review_required');
   const hold=()=>first(commercial,'SELECT * FROM dana_review_meter_hold WHERE request_id=? AND owner_id=? AND invoice_id=?',row.request_id,owner,row.invoice_id);
   const h=await hold();if(!h||h.provider!=='openai-responses'||h.model!==row.model_id||h.rate_version!==row.rate_version||h.modality!=='text'||
    await hash(h.quote_json)!==row.quote_digest||await hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms])!==row.hold_digest||h.max_units!==row.reserved_micro_usd)return result('review_required');
   const q=JSON.parse(h.quote_json);
   if(q.operationKey!==op||q.proposalDigest!==row.proposal_digest||q.pricingDigest!==row.pricing_digest||q.inputBound!==row.input_bound||q.outputBound!==row.output_bound||
    q.provider!=='openai-responses'||q.modality!=='text'||q.model!==model||row.model_id!==model||q.version!==version||row.rate_version!==version||q.maxUnitsCost!==h.max_units||q.inputMicroUsdPerMillion!==inputRate||q.outputMicroUsdPerMillion!==outputRate||!positive(row.input_bound)||row.input_bound>16384||!positive(row.output_bound)||row.output_bound>4096||!hex(row.budget_binding_digest)||row.pricing_digest!==await hash(['core-task-pricing-v1',row.budget_binding_digest,version,String(inputRate),String(outputRate)])||row.request_id!=='agent:'+await hash(['commercial-agent-request-v1',op])||calculateProviderCostMicroUsd({inputTokens:row.input_bound,outputTokens:row.output_bound,inputRateMicroUsdPerMillion:BigInt(inputRate),outputRateMicroUsdPerMillion:BigInt(outputRate)})!==BigInt(h.max_units))return result('review_required');
   const receipt='agent-response:'+await hash(['openai',row.response_id]);
   const attested=()=>verifyHold({requestId:row.request_id,userId:owner,invoiceId:row.invoice_id,holdDigest:row.hold_digest,quote:h.quote_json,now:clock()});
   const getIntent=()=>first(app,'SELECT * FROM core_agent_commercial_settlement_intents WHERE operation_key=?',op);
   let intent=await getIntent();
   if(!intent){
    if(!await attested())return result('review_required');
    const request=Object.freeze({scope:Object.freeze({userId:owner,workspaceId:row.workspace_id,taskId:row.task_id}),runId:row.run_id,operationKey:op,modelId:row.model_id,rateVersion:row.rate_version,budgetBindingDigest:row.budget_binding_digest,pricingDigest:row.pricing_digest,receiptRef:row.receipt_ref,proposalDigest:row.proposal_digest,bindingDigest:row.observation_binding_digest,observationDigest:row.observation_digest,acceptanceDigest:row.acceptance_digest,inputBound:row.input_bound,outputBound:row.output_bound});
    const verifyUsage=createCoreOpenAIUsageVerifier(env,{fetchImpl,authorize:async()=>await authorized()&&JSON.stringify(await read())===JSON.stringify(row),attestTariff:async(b,p)=>p.quoteDigest===row.quote_digest&&p.holdDigest===row.hold_digest&&p.reservedMicroUsd===h.max_units&&await attested()});
    const e=await verifyUsage(request);
    if(e?.verified!==true||e.final!==true||e.standardTextOnly!==true||e.allIn!==true||e.providerStatus!=='completed')return result('review_required');
    const usage=normalizeTextUsageReceipt(e.response,row.model_id);
    if(!usage||usage.requestId!==row.response_id||usage.inputTokens>row.input_bound||usage.outputTokens>row.output_bound)return result('review_required');
    const amount=Number(calculateProviderCostMicroUsd({inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,inputRateMicroUsdPerMillion:BigInt(q.inputMicroUsdPerMillion),outputRateMicroUsdPerMillion:BigInt(q.outputMicroUsdPerMillion)}));
    const at=clock();
    if(!positive(amount)||amount>h.max_units||!positive(at)||at<h.held_ms||JSON.stringify(await read())!==JSON.stringify(row)||JSON.stringify(await hold())!==JSON.stringify(h))return result('review_required');
    const evidence=await hash(['commercial-settlement-v1',request,usage,amount,at]);
    if(!await authorized()||!await attested())return result('review_required');
    await write(app,'INSERT OR IGNORE INTO core_agent_commercial_settlement_intents VALUES(?,?,?,?,?,?)',op,row.response_id,receipt,evidence,amount,at);
    intent=await getIntent();
    if(intent?.evidence_digest!==evidence)return result('review_required');
   }
   if(!intent||intent.response_id!==row.response_id||intent.receipt_id!==receipt||!hex(intent.evidence_digest)||!positive(intent.actual_units)||intent.actual_units>h.max_units||!positive(intent.final_ms)||intent.final_ms<h.held_ms||intent.final_ms>clock())return result('review_required');
   const getOutcome=()=>first(commercial,'SELECT * FROM dana_review_meter_outcome WHERE request_id=?',row.request_id);
   let outcome=await getOutcome();
   if(!outcome){
    // A new charge still requires the original grant to be eligible at the
    // recorded observation time; never invent or backdate that observation.
    if(JSON.stringify(await read())!==JSON.stringify(row)||JSON.stringify(await hold())!==JSON.stringify(h))return result('review_required');
    const postingAt=clock();if(!positive(postingAt)||postingAt<intent.final_ms||!await authorized()||!await attested())return result('review_required');
    // Conservative posting policy: refuse new posting after term expiry or reversal.
    // Check in the same commercial transaction as the existing outcome/debit trigger.
    try{await write(commercial,`INSERT INTO dana_review_meter_outcome
     SELECT h.request_id,h.invoice_id,h.owner_id,h.provider,?,'measured',?,?
     FROM dana_review_meter_hold h JOIN bor_commercial_credit_lots g ON g.order_id=h.invoice_id AND g.user_id=h.owner_id
     WHERE h.request_id=? AND h.invoice_id=? AND h.owner_id=? AND h.provider=? AND h.quote_json=? AND h.max_units=? AND h.held_ms=?
     AND g.starts_ms<=? AND g.ends_ms>? AND NOT EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id)
     AND NOT EXISTS(SELECT 1 FROM dana_review_grant g2 JOIN dana_review_hold z ON z.invoice_id=g2.invoice_id WHERE g2.owner_id=h.owner_id AND g2.ends_ms>?)
     AND NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure z ON z.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=h.owner_id)
     AND NOT EXISTS(SELECT 1 FROM dana_commercial_term_replacement z WHERE z.prior_invoice=h.invoice_id)
     AND NOT EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders u JOIN dana_commercial_upgrade_offers q ON q.offer_id=u.offer_id WHERE q.source_term=h.invoice_id AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure z WHERE z.invoice_id=u.invoice_id) AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure z WHERE z.invoice_id=u.invoice_id))
     AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)`,receipt,intent.actual_units,intent.final_ms,row.request_id,row.invoice_id,owner,h.provider,h.quote_json,h.max_units,h.held_ms,postingAt,postingAt,postingAt);}catch{
     // A concurrent commit or ambiguous result must match the immutable intent.
    }
    outcome=await getOutcome();
   }
   if(!outcome||outcome.invoice_id!==row.invoice_id||outcome.owner_id!==owner||outcome.provider!==h.provider||outcome.receipt_id!==receipt||outcome.kind!=='measured'||outcome.units!==intent.actual_units||outcome.final_ms!==intent.final_ms)return result('review_required');
   const debit=await first(commercial,'SELECT 1 FROM dana_review_usage WHERE request_id=? AND invoice_id=? AND owner_id=? AND units=? AND used_ms=?',row.request_id,row.invoice_id,owner,intent.actual_units,intent.final_ms);
   if(!debit)return result('review_required');
   const digest=await hash(['commercial-outcome-v1',row.request_id,row.invoice_id,owner,receipt,intent.actual_units,intent.final_ms,intent.evidence_digest]);
   if(!await authorized()||JSON.stringify(await read())!==JSON.stringify(row))return result('review_required');
   await write(app,'INSERT OR IGNORE INTO core_agent_commercial_settlement_acks VALUES(?,?)',op,digest);
   return result(await authorized()&&(await first(app,'SELECT outcome_digest FROM core_agent_commercial_settlement_acks WHERE operation_key=?',op))?.outcome_digest===digest?'outcome_confirmed':'review_required');
  }catch{return result('review_required');}
 }});
}
