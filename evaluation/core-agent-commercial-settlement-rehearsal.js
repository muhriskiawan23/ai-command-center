// Offline split-database measured settlement proof only. No live provider,
// actual customer entitlement, or task finalization. The trusted usage reader
// is injected by the fixture, never supplied by an API caller.
import {createHash} from 'node:crypto';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {normalizeTextUsageReceipt} from '../src/provider-usage-receipt.js';
import {agentMeteredAcceptanceDigest} from './core-d1-agent-metered.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const memoryOnly=db=>db?.prepare('PRAGMA database_list').all().every(r=>r.file==='')&&db.prepare('PRAGMA foreign_keys').get().foreign_keys===1;
const result=status=>Object.freeze({status,dispatchAuthorized:false,commercialEntitlement:false,taskFinalized:false});
export function createOfflineAgentCommercialSettlement({app,commercial,rehearsal,projectRef,verifyUsage,clock=Date.now}={}){
 if(rehearsal!==true||app===commercial||!memoryOnly(app)||!memoryOnly(commercial)||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(projectRef??'')||typeof verifyUsage!=='function'||typeof clock!=='function')throw Error('isolated_settlement_required');
 return Object.freeze({async settle(auth,target){
  const owner=auth?.session?.id,token=auth?.sessionHash,op=target?.operationKey;
  if(!/^\d{6,64}$/.test(owner??'')||!hex(token)||!/^task-budget:[a-f0-9]{64}$/.test(op??''))return result('review_required');
  const read=()=>app.prepare(`SELECT i.*,h.invoice_id,h.hold_digest,p.response_id,p.model_id,p.correlation,p.request_digest,p.acceptance_digest,c.receipt_ref,
     r.pricing_digest,r.rate_version,r.reserved_micro_usd,m.input_bound,m.output_bound
   FROM core_agent_commercial_intents i JOIN core_agent_commercial_hold_pins h USING(operation_key)
   JOIN core_agent_response_pins p ON p.user_id=i.user_id AND p.workspace_id=i.workspace_id AND p.task_id=i.task_id AND p.run_id=i.run_id
   JOIN core_agent_external_claims c ON c.user_id=i.user_id AND c.workspace_id=i.workspace_id AND c.task_id=i.task_id AND c.run_id=i.run_id
   JOIN core_task_budget_reservations r ON r.operation_key=i.operation_key AND r.user_id=i.user_id AND r.workspace_id=i.workspace_id AND r.task_id=i.task_id
   JOIN core_agent_budget_bindings m ON m.operation_key=r.operation_key
   WHERE i.operation_key=? AND i.user_id=? AND i.workspace_id=? AND i.task_id=? AND i.run_id=? AND i.proposal_digest=?
   AND p.project_ref=? AND p.model_id=r.model_id AND r.provider='openai' AND c.proposal_digest=i.proposal_digest AND m.proposal_digest=i.proposal_digest
   AND c.accepted_at IS NOT NULL AND p.acceptance_digest=c.acceptance_digest
   AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=i.user_id AND s.token_hash=? AND s.expires_at>?)`).get(op,owner,target.workspaceId,target.taskId,target.runId,target.proposalDigest,projectRef,token,Math.floor(clock()/1000));
  try{
   const row=read();if(!row||!hex(row.request_digest)||row.correlation!==hash(['bor-agent-responses-v1',row.proposal_digest,row.receipt_ref,op,row.pricing_digest])||
    row.acceptance_digest!==agentMeteredAcceptanceDigest(row.proposal_digest,row.receipt_ref,row.model_id,row.response_id))return result('review_required');
   const hold=()=>commercial.prepare('SELECT * FROM dana_review_meter_hold WHERE request_id=? AND owner_id=? AND invoice_id=?').get(row.request_id,owner,row.invoice_id);
   const h=hold();if(!h||h.provider!=='openai-responses'||h.model!==row.model_id||h.rate_version!==row.rate_version||h.modality!=='text'||
    hash(h.quote_json)!==row.quote_digest||hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms])!==row.hold_digest||h.max_units!==row.reserved_micro_usd)return result('review_required');
   const q=JSON.parse(h.quote_json);
   if(q.operationKey!==op||q.proposalDigest!==row.proposal_digest||q.pricingDigest!==row.pricing_digest||q.inputBound!==row.input_bound||q.outputBound!==row.output_bound||
    !positive(q.inputMicroUsdPerMillion)||!positive(q.outputMicroUsdPerMillion))return result('review_required');
   const receipt='agent-response:'+hash(['openai',row.response_id]);
   const getIntent=()=>app.prepare('SELECT * FROM core_agent_commercial_settlement_intents WHERE operation_key=?').get(op);
   let intent=getIntent();
   if(!intent){
    const request=Object.freeze({operationKey:op,userId:owner,workspaceId:row.workspace_id,taskId:row.task_id,runId:row.run_id,projectRef,responseId:row.response_id,modelId:row.model_id,correlation:row.correlation,acceptanceDigest:row.acceptance_digest,requestDigest:row.request_digest});
    const e=await verifyUsage(request);
    if(e?.verified!==true||e.final!==true||e.standardTextOnly!==true||e.allIn!==true||e.providerStatus!=='completed'||!Object.keys(request).every(k=>e[k]===request[k]))return result('review_required');
    const usage=normalizeTextUsageReceipt(e.response,row.model_id);
    if(!usage||usage.requestId!==row.response_id||usage.inputTokens>row.input_bound||usage.outputTokens>row.output_bound)return result('review_required');
    const amount=Number(calculateProviderCostMicroUsd({inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,inputRateMicroUsdPerMillion:BigInt(q.inputMicroUsdPerMillion),outputRateMicroUsdPerMillion:BigInt(q.outputMicroUsdPerMillion)}));
    const at=clock();
    if(!positive(amount)||amount>h.max_units||!positive(at)||at<h.held_ms||JSON.stringify(read())!==JSON.stringify(row)||JSON.stringify(hold())!==JSON.stringify(h))return result('review_required');
    const evidence=hash(['commercial-settlement-v1',request,usage,amount,at]);
    app.prepare('INSERT OR IGNORE INTO core_agent_commercial_settlement_intents VALUES(?,?,?,?,?,?)').run(op,row.response_id,receipt,evidence,amount,at);
    intent=getIntent();
    if(intent?.evidence_digest!==evidence)return result('review_required');
   }
   if(!intent||intent.response_id!==row.response_id||intent.receipt_id!==receipt||!hex(intent.evidence_digest)||!positive(intent.actual_units)||intent.actual_units>h.max_units||!positive(intent.final_ms)||intent.final_ms<h.held_ms||intent.final_ms>clock())return result('review_required');
   const getOutcome=()=>commercial.prepare('SELECT * FROM dana_review_meter_outcome WHERE request_id=?').get(row.request_id);
   let outcome=getOutcome();
   if(!outcome){
    // A new charge still requires the original grant to be eligible at the
    // recorded observation time; never invent or backdate that observation.
    if(commercial.prepare('SELECT 1 FROM dana_ledger_reversal WHERE invoice_id=?').get(row.invoice_id))return result('review_required');
    commercial.prepare('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)').run(row.request_id,row.invoice_id,owner,h.provider,receipt,'measured',intent.actual_units,intent.final_ms);
    outcome=getOutcome();
   }
   if(!outcome||outcome.invoice_id!==row.invoice_id||outcome.owner_id!==owner||outcome.provider!==h.provider||outcome.receipt_id!==receipt||outcome.kind!=='measured'||outcome.units!==intent.actual_units||outcome.final_ms!==intent.final_ms)return result('review_required');
   const debit=commercial.prepare('SELECT 1 FROM dana_review_usage WHERE request_id=? AND invoice_id=? AND owner_id=? AND units=? AND used_ms=?').get(row.request_id,row.invoice_id,owner,intent.actual_units,intent.final_ms);
   if(!debit)return result('review_required');
   const digest=hash(['commercial-outcome-v1',row.request_id,row.invoice_id,owner,receipt,intent.actual_units,intent.final_ms,intent.evidence_digest]);
   app.prepare('INSERT OR IGNORE INTO core_agent_commercial_settlement_acks VALUES(?,?)').run(op,digest);
   return result(app.prepare('SELECT outcome_digest FROM core_agent_commercial_settlement_acks WHERE operation_key=?').get(op)?.outcome_digest===digest?'outcome_confirmed':'review_required');
  }catch{return result('review_required');}
 }});
}
