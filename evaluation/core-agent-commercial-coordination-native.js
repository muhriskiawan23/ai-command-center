// Local native D1 rehearsal only. No live credentials or deployment.
// Cross-database operations are NOT atomic; immutable intent survives partial writes.
import {createHash} from 'node:crypto';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const result=(status)=>Object.freeze({status,dispatchAuthorized:false,commercialEntitlement:false});
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const write=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
async function localPair(app,commercial,fixtureId){
 const a=await first(app,'SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1');
 const b=await first(commercial,'SELECT fixture_id FROM bor_native_commercial_fixture WHERE id=1');
 return a?.fixture_id===fixtureId&&b?.fixture_id===fixtureId;
}
export function createNativeAgentCommercialCoordinator({app,commercial,rehearsal,fixtureId,tariff,clock=Date.now}={}){
 if(rehearsal!==true||app===commercial||!app?.prepare||!commercial?.prepare||!hex(fixtureId)||typeof clock!=='function'||
 !id(tariff?.model)||!id(tariff?.version)||!pos(tariff?.inputRate)||!pos(tariff?.outputRate))throw Error('isolated_commercial_coordination_required');
 const model=tariff.model,version=tariff.version,inputRate=tariff.inputRate,outputRate=tariff.outputRate;
 return Object.freeze({async reserve(auth,target){
  const owner=auth?.session?.id,sessionHash=auth?.sessionHash,keys=[owner,target?.workspaceId,target?.taskId],op=target?.operationKey,runId=target?.runId,proposal=target?.proposalDigest;
  if(typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||!keys.every(id)||!hex(sessionHash)||!id(runId)||!hex(proposal)||!/^task-budget:[a-f0-9]{64}$/.test(op??''))return result('review_required');
  const requestId='agent:'+hash(['commercial-agent-request-v1',op]);
  const read=async()=>{
   const now=clock();if(!pos(now))return null;
   const r=await first(app,`SELECT r.*,m.proposal_digest,m.input_bound,m.output_bound,j.revision
    FROM core_task_budget_reservations r JOIN core_agent_budget_bindings m USING(user_id,workspace_id,task_id)
    JOIN core_task_journals j USING(user_id,workspace_id,task_id)
    JOIN core_action_approvals a ON a.user_id=m.user_id AND a.workspace_id=m.workspace_id AND a.task_id=m.task_id AND a.approval_id=m.approval_id
    WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.operation_key=? AND m.operation_key=r.operation_key
    AND m.proposal_digest=? AND a.proposal_digest=m.proposal_digest AND a.consumed_at IS NULL AND a.issued_at<=? AND a.expires_at>?
    AND j.revision=r.expected_revision AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=r.user_id AND s.token_hash=? AND s.expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=r.operation_key)
    AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=r.operation_key)`,...keys,op,proposal,now,now,sessionHash,Math.floor(now/1000));
   if(!r||r.provider!=='openai'||r.model_id!==model||r.rate_version!==version||!pos(r.input_bound)||!pos(r.output_bound)||!pos(r.reserved_micro_usd)||r.reserved_micro_usd>2000000||
    calculateProviderCostMicroUsd({inputTokens:r.input_bound,outputTokens:r.output_bound,inputRateMicroUsdPerMillion:BigInt(inputRate),outputRateMicroUsdPerMillion:BigInt(outputRate)})!==BigInt(r.reserved_micro_usd))return null;
   return r;
  };
  try{
   if(!await localPair(app,commercial,fixtureId))return result('review_required');
   const r=await read();if(!r)return result('review_required');
   const quote=JSON.stringify({provider:'openai-responses',model,version,modality:'text',inputBound:r.input_bound,outputBound:r.output_bound,maxUnitsCost:r.reserved_micro_usd,inputMicroUsdPerMillion:inputRate,outputMicroUsdPerMillion:outputRate,operationKey:op,proposalDigest:proposal,pricingDigest:r.pricing_digest});
   const quoteDigest=hash(quote),at=clock();
   await write(app,'INSERT OR IGNORE INTO core_agent_commercial_intents VALUES(?,?,?,?,?,?,?,?,?)',op,...keys,runId,requestId,proposal,quoteDigest,at);
   const intent=await first(app,'SELECT * FROM core_agent_commercial_intents WHERE operation_key=?',op);
   if(!intent||intent.user_id!==owner||intent.workspace_id!==keys[1]||intent.task_id!==keys[2]||intent.run_id!==runId||intent.request_id!==requestId||intent.proposal_digest!==proposal||intent.quote_digest!==quoteDigest)return result('review_required');
   const lookup=()=>first(commercial,'SELECT h.* FROM dana_review_meter_hold h WHERE h.request_id=? AND h.owner_id=? AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)',requestId,owner);
   let hold=await lookup();
   if(!hold){
    // Same deterministic request ID on every reconciliation attempt. Existing
    // commercial triggers enforce balance, owner, refund and term eligibility.
    const freshBeforeHold=await read();if(!freshBeforeHold||JSON.stringify(freshBeforeHold)!==JSON.stringify(r))return result('review_required');
    const heldAt=clock();if(!pos(heldAt)||heldAt<at)return result('review_required');
    try{await write(commercial,`INSERT INTO dana_review_meter_hold
    SELECT ?,g.invoice_id,g.owner_id,'openai-responses',?,?,'text',?,?,?
    FROM dana_review_grant g JOIN dana_review_meter_balance b ON b.invoice_id=g.invoice_id AND b.owner_id=g.owner_id
    WHERE g.owner_id=? AND g.starts_ms<=? AND g.ends_ms>? AND b.grant_units-b.spent_units-b.held_units>=?
    ORDER BY g.ends_ms,g.invoice_id LIMIT 1`,requestId,model,version,quote,r.reserved_micro_usd,heldAt,owner,heldAt,heldAt,r.reserved_micro_usd);}catch{
     // A concurrent insert or ambiguous write is recoverable only by exact readback.
    }
    hold=await lookup();
   }
   if(!hold||hold.quote_json!==quote||hold.max_units!==r.reserved_micro_usd||hold.provider!=='openai-responses'||hold.model!==model||hold.rate_version!==version||hold.modality!=='text')return result('review_required');
   const holdDigest=hash([hold.request_id,hold.invoice_id,hold.owner_id,hold.quote_json,hold.max_units,hold.held_ms]);
   // No release after a partial write. Read back the application state before
   // pinning; this is observational evidence, NOT permission to send.
   const fresh=await read();if(!fresh||JSON.stringify(fresh)!==JSON.stringify(r))return result('review_required');
   // Fence approval/session and reservation again inside the pin write.
   const pinAt=clock();if(!pos(pinAt)||pinAt<at)return result('review_required');
   await write(app,`INSERT OR IGNORE INTO core_agent_commercial_hold_pins
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM core_task_budget_reservations r JOIN core_agent_budget_bindings m USING(user_id,workspace_id,task_id)
     JOIN core_task_journals j USING(user_id,workspace_id,task_id)
     JOIN core_action_approvals a ON a.user_id=m.user_id AND a.workspace_id=m.workspace_id AND a.task_id=m.task_id AND a.approval_id=m.approval_id
     WHERE r.operation_key=? AND r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.binding_digest=? AND r.pricing_digest=? AND r.reserved_micro_usd=? AND m.operation_key=r.operation_key AND m.proposal_digest=? AND m.input_bound=? AND m.output_bound=?
     AND j.revision=r.expected_revision AND a.proposal_digest=m.proposal_digest AND a.consumed_at IS NULL AND a.issued_at<=? AND a.expires_at>?
     AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=r.user_id AND s.token_hash=? AND s.expires_at>?)
     AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=r.operation_key)
     AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=r.operation_key))`,op,hold.invoice_id,holdDigest,op,...keys,r.binding_digest,r.pricing_digest,r.reserved_micro_usd,proposal,r.input_bound,r.output_bound,pinAt,pinAt,sessionHash,Math.floor(pinAt/1000));
   const pin=await first(app,'SELECT * FROM core_agent_commercial_hold_pins WHERE operation_key=?',op);
   const after=await read();
   return result(after&&JSON.stringify(after)===JSON.stringify(r)&&pin?.invoice_id===hold.invoice_id&&pin.hold_digest===holdDigest?'hold_confirmed':'review_required');
  }catch{return result('review_required');}
 }});
}
