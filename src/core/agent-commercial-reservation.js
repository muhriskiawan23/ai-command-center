// Server-only reservation coordinator for the existing canonical commercial ledger.
// Cross-database writes are not atomic. Durable intent and exact readback
// are required; a partial write remains held for reconciliation, not refund.
import {sha256Hex} from '../http.js';
import {calculateProviderCostMicroUsd} from '../credit-metering.js';
import {getDanaCommercialAccountContext} from '../dana-commercial-notify-runtime.js';
import {createCommercialAgentHoldVerifier} from './agent-commercial-hold-verifier.js';
const hash=x=>sha256Hex(JSON.stringify(x));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const result=(status)=>Object.freeze({status,dispatchAuthorized:false,commercialEntitlement:false});
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const write=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const holdInsertSql=`INSERT INTO dana_review_meter_hold
 SELECT ?,l.order_id,l.user_id,'openai-responses',?,?,'text',?,?,?
 FROM bor_commercial_credit_lots l JOIN dana_review_meter_balance b ON b.invoice_id=l.order_id AND b.owner_id=l.user_id
 WHERE l.user_id=? AND l.starts_ms<=? AND l.ends_ms>? AND l.settled_ms<=?
 AND b.grant_units-b.spent_units-b.held_units>=?
 ORDER BY l.ends_ms,l.order_id LIMIT 1`;
export function createCommercialAgentReservationCoordinator(env,{tariff,authorize,clock=Date.now}={}){
 const app=env?.DB,commercialBinding=env?.DANA_COMMERCIAL_DB,ownerPilot=env?.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID;
 const enabled=()=>env?.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED==='true'&&env.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.DB===app&&env.DANA_COMMERCIAL_DB===commercialBinding&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID===ownerPilot&&env.BOR_OPENAI_BOUNDED_RESPONSES_MODEL===model;
 if(!app?.prepare||!app?.batch||!/^\d{6,64}$/.test(ownerPilot??'')||typeof authorize!=='function'||typeof clock!=='function'||
 !id(tariff?.model)||!id(tariff?.version)||!pos(tariff?.inputRate)||!pos(tariff?.outputRate))throw Error('commercial_agent_reservation_unconfigured');
 const verifyHold=createCommercialAgentHoldVerifier(env,{clock});
 const model=tariff.model,version=tariff.version,inputRate=tariff.inputRate,outputRate=tariff.outputRate;
 return Object.freeze({async reserve(auth,target){
  const owner=auth?.session?.id,sessionHash=auth?.sessionHash,keys=[owner,target?.workspaceId,target?.taskId],op=target?.operationKey,runId=target?.runId,proposal=target?.proposalDigest;
  if(typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||!keys.every(id)||!hex(sessionHash)||!id(runId)||!hex(proposal)||!/^task-budget:[a-f0-9]{64}$/.test(op??''))return result('review_required');
  if(!enabled()||owner!==ownerPilot)return result('review_required');
  const approved=Object.freeze({workspaceId:keys[1],taskId:keys[2],operationKey:op,runId,proposalDigest:proposal});
  const current=()=>enabled()&&auth?.session?.id===owner&&auth?.sessionHash===sessionHash;
  const authorized=async()=>current()&&await authorize(auth,approved)===true&&current();
  const requestId='agent:'+await hash(['commercial-agent-request-v1',op]);
  const read=async()=>{
   const now=clock();if(!pos(now)||!await authorized())return null;
   const r=await first(app,`SELECT r.*,m.proposal_digest,m.input_bound,m.output_bound,j.revision
    FROM core_task_budget_reservations r JOIN core_agent_budget_bindings m USING(user_id,workspace_id,task_id)
    JOIN core_task_journals j USING(user_id,workspace_id,task_id)
    JOIN core_action_approvals a ON a.user_id=m.user_id AND a.workspace_id=m.workspace_id AND a.task_id=m.task_id AND a.approval_id=m.approval_id
    WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.operation_key=? AND m.operation_key=r.operation_key
    AND m.proposal_digest=? AND a.proposal_digest=m.proposal_digest AND a.consumed_at IS NULL AND a.issued_at<=? AND a.expires_at>?
    AND j.revision=r.expected_revision AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=r.user_id AND s.token_hash=? AND s.created_at<=? AND s.expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=r.operation_key)
    AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=r.operation_key)`,...keys,op,proposal,now,now,sessionHash,Math.floor(now/1000),Math.floor(now/1000));
   if(!r||r.provider!=='openai'||r.model_id!==model||r.rate_version!==version||r.day!==new Date(now).toISOString().slice(0,10)||!hex(r.binding_digest)||r.pricing_digest!==await hash(['core-task-pricing-v1',r.binding_digest,version,String(inputRate),String(outputRate)])||!pos(r.input_bound)||r.input_bound>16384||!pos(r.output_bound)||r.output_bound>4096||!pos(r.reserved_micro_usd)||r.reserved_micro_usd>2000000||
    calculateProviderCostMicroUsd({inputTokens:r.input_bound,outputTokens:r.output_bound,inputRateMicroUsdPerMillion:BigInt(inputRate),outputRateMicroUsdPerMillion:BigInt(outputRate)})!==BigInt(r.reserved_micro_usd))return null;
   return r;
  };
  try{
   if(!await authorized())return result('review_required');
   const {db:commercial}=await getDanaCommercialAccountContext(env);
   if(commercial!==commercialBinding||!await authorized())return result('review_required');
   const r=await read();if(!r)return result('review_required');
   const quote=JSON.stringify({provider:'openai-responses',model,version,modality:'text',inputBound:r.input_bound,outputBound:r.output_bound,maxUnitsCost:r.reserved_micro_usd,inputMicroUsdPerMillion:inputRate,outputMicroUsdPerMillion:outputRate,operationKey:op,proposalDigest:proposal,pricingDigest:r.pricing_digest});
   const quoteDigest=await hash(quote),at=clock();
   if(!pos(at)||!await authorized())return result('review_required');
   await write(app,'INSERT OR IGNORE INTO core_agent_commercial_intents VALUES(?,?,?,?,?,?,?,?,?)',op,...keys,runId,requestId,proposal,quoteDigest,at);
   const intent=await first(app,'SELECT * FROM core_agent_commercial_intents WHERE operation_key=?',op);
   if(!intent||intent.user_id!==owner||intent.workspace_id!==keys[1]||intent.task_id!==keys[2]||intent.run_id!==runId||intent.request_id!==requestId||intent.proposal_digest!==proposal||intent.quote_digest!==quoteDigest)return result('review_required');
   const lookup=()=>first(commercial,'SELECT h.* FROM dana_review_meter_hold h WHERE h.request_id=? AND h.owner_id=? AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)',requestId,owner);
   let hold=await lookup();
   if(!hold){
    // Same deterministic request ID on every reconciliation attempt. Existing
    // commercial triggers enforce balance, owner, refund and term eligibility.
    const freshBeforeHold=await read();if(!freshBeforeHold||JSON.stringify(freshBeforeHold)!==JSON.stringify(r))return result('review_required');
    const heldAt=clock();if(!pos(heldAt)||heldAt<at||!await authorized()||env.DANA_COMMERCIAL_DB!==commercial)return result('review_required');
    try{await write(commercial,holdInsertSql,requestId,model,version,quote,r.reserved_micro_usd,heldAt,owner,heldAt,heldAt,heldAt,r.reserved_micro_usd);}catch{
     // A concurrent insert or ambiguous write is recoverable only by exact readback.
    }
    hold=await lookup();
   }
   if(!hold||hold.quote_json!==quote||hold.max_units!==r.reserved_micro_usd||hold.provider!=='openai-responses'||hold.model!==model||hold.rate_version!==version||hold.modality!=='text')return result('review_required');
   const holdDigest=await hash([hold.request_id,hold.invoice_id,hold.owner_id,hold.quote_json,hold.max_units,hold.held_ms]);
   const attested=()=>verifyHold({requestId,userId:owner,invoiceId:hold.invoice_id,holdDigest,quote,now:clock()});
   if(!await attested())return result('review_required');
   // No release after a partial write. Read back the application state before
   // pinning; this is observational evidence, NOT permission to send.
   const fresh=await read();if(!fresh||JSON.stringify(fresh)!==JSON.stringify(r))return result('review_required');
   // Fence approval/session and reservation again inside the pin write.
   const pinAt=clock();if(!pos(pinAt)||pinAt<at||!await authorized())return result('review_required');
   await write(app,`INSERT OR IGNORE INTO core_agent_commercial_hold_pins
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM core_task_budget_reservations r JOIN core_agent_budget_bindings m USING(user_id,workspace_id,task_id)
     JOIN core_task_journals j USING(user_id,workspace_id,task_id)
     JOIN core_action_approvals a ON a.user_id=m.user_id AND a.workspace_id=m.workspace_id AND a.task_id=m.task_id AND a.approval_id=m.approval_id
     WHERE r.operation_key=? AND r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.binding_digest=? AND r.pricing_digest=? AND r.reserved_micro_usd=? AND m.operation_key=r.operation_key AND m.proposal_digest=? AND m.input_bound=? AND m.output_bound=?
     AND j.revision=r.expected_revision AND a.proposal_digest=m.proposal_digest AND a.consumed_at IS NULL AND a.issued_at<=? AND a.expires_at>?
     AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=r.user_id AND s.token_hash=? AND s.created_at<=? AND s.expires_at>?)
     AND NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases x WHERE x.operation_key=r.operation_key)
     AND NOT EXISTS(SELECT 1 FROM core_task_budget_settlements x WHERE x.operation_key=r.operation_key))`,op,hold.invoice_id,holdDigest,op,...keys,r.binding_digest,r.pricing_digest,r.reserved_micro_usd,proposal,r.input_bound,r.output_bound,pinAt,pinAt,sessionHash,Math.floor(pinAt/1000),Math.floor(pinAt/1000));
   const pin=await first(app,'SELECT * FROM core_agent_commercial_hold_pins WHERE operation_key=?',op);
   const after=await read();
   return result(after&&JSON.stringify(after)===JSON.stringify(r)&&pin?.invoice_id===hold.invoice_id&&pin.hold_digest===holdDigest&&await attested()&&await authorized()?'hold_confirmed':'review_required');
  }catch{return result('review_required');}
 }});
}
