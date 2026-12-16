// Offline, read-only commercial hold fence for start and dispatch. The
// external check cannot be atomic with the application D1 transaction.
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const tables="name IN ('core_agent_commercial_intents','core_agent_commercial_hold_pins','core_agent_commercial_settlement_intents','core_agent_commercial_settlement_acks')";
export async function prepareCommercialDispatchFence(db,{enabled,verifyHold,keys,runId,proposalDigest,budget,inputRate,outputRate,now}){
 const deny=()=>{throw Error('agent_commercial_hold_required')};
 const installed=(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND "+tables).bind().all()).results;
 if(!enabled){
  if(installed.length)deny();
  return ()=>[db.prepare("SELECT json(CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND "+tables+") THEN 'null' ELSE 'commercial hold required' END)")];
 }
 if(installed.length!==4||typeof verifyHold!=='function'||!Number.isSafeInteger(now))deny();
 const {operationKey,modelId,rateVersion,pricingDigest,inputBound,outputBound,reservedMicroUsd}=budget;
 const quote=JSON.stringify({provider:'openai-responses',model:modelId,version:rateVersion,modality:'text',inputBound,outputBound,maxUnitsCost:reservedMicroUsd,inputMicroUsdPerMillion:inputRate,outputMicroUsdPerMillion:outputRate,operationKey,proposalDigest,pricingDigest});
 const quoteDigest=hash(quote),requestId='agent:'+hash(['commercial-agent-request-v1',operationKey]);
 const from="FROM core_agent_commercial_intents i JOIN core_agent_commercial_hold_pins h USING(operation_key) WHERE i.operation_key=? AND i.user_id=? AND i.workspace_id=? AND i.task_id=? AND i.run_id=? AND i.proposal_digest=? AND i.request_id=? AND i.quote_digest=? AND i.created_ms<=? AND NOT EXISTS(SELECT 1 FROM core_agent_commercial_settlement_intents s WHERE s.operation_key=i.operation_key)";
 const args=[operationKey,...keys,runId,proposalDigest,requestId,quoteDigest,now];
 const rows=(await db.prepare('SELECT h.invoice_id,h.hold_digest '+from).bind(...args).all()).results;
 const r=rows.length===1?rows[0]:null;
 if(!r||!hex(r.hold_digest)||typeof r.invoice_id!=='string'||!r.invoice_id)deny();
 if(await verifyHold(Object.freeze({requestId,userId:keys[0],invoiceId:r.invoice_id,holdDigest:r.hold_digest,quote,now}))!==true)deny();
 return ()=>[db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 "+from+" AND h.invoice_id=? AND h.hold_digest=?) THEN 'null' ELSE 'commercial hold changed' END)").bind(...args,r.invoice_id,r.hold_digest)];
}
// This reader accepts only a disposable in-memory SQLite commercial fixture.
// It reads the existing hold and outcome tables, never creates or releases holds.
export function createOfflineCommercialHoldVerifier(commercial,{rehearsal,clock=Date.now}={}){
 if(rehearsal!==true||typeof clock!=='function'||!commercial?.prepare('PRAGMA database_list').all().every(r=>r.file==='')||commercial.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('isolated_commercial_hold_reader_required');
 return req=>{
  try{
   const at=clock();
   if(!Number.isSafeInteger(at)||at<req.now)return false;
   const h=commercial.prepare(`SELECT h.* FROM dana_review_meter_hold h JOIN dana_review_grant g ON g.invoice_id=h.invoice_id AND g.owner_id=h.owner_id
    WHERE h.request_id=? AND h.owner_id=? AND h.invoice_id=? AND h.held_ms<=? AND g.starts_ms<=? AND g.ends_ms>?
    AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)
    AND NOT EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id)
    AND NOT EXISTS(SELECT 1 FROM dana_review_grant g2 JOIN dana_review_hold x ON x.invoice_id=g2.invoice_id WHERE g2.owner_id=h.owner_id AND g2.ends_ms>?)
    AND NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=h.owner_id)`).get(req.requestId,req.userId,req.invoiceId,at,at,at,at);
   return !!h&&h.quote_json===req.quote&&h.provider==='openai-responses'&&hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms])===req.holdDigest;
  }catch{return false;}
 };
}

// Native D1 rehearsal reader, only a local harness supplies the binding.
// Explicit local attestation prevents accidental reuse on an arbitrary DB.
export function createNativeCommercialHoldVerifier(commercial,{rehearsal,clock=Date.now}={}){
 if(rehearsal!==true||!commercial?.prepare||typeof clock!=='function')throw Error('native_commercial_hold_reader_required');
 return async req=>{
  try{
   const at=clock();if(!Number.isSafeInteger(at)||at<req.now)return false;
   const marker=await commercial.prepare("SELECT id FROM bor_native_commercial_fixture WHERE id=1").first();
   if(marker?.id!==1)return false;
   const h=await commercial.prepare(`SELECT h.* FROM dana_review_meter_hold h JOIN dana_review_grant g ON g.invoice_id=h.invoice_id AND g.owner_id=h.owner_id
    WHERE h.request_id=? AND h.owner_id=? AND h.invoice_id=? AND h.held_ms<=? AND g.starts_ms<=? AND g.ends_ms>?
    AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)
    AND NOT EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id)
    AND NOT EXISTS(SELECT 1 FROM dana_review_grant g2 JOIN dana_review_hold x ON x.invoice_id=g2.invoice_id WHERE g2.owner_id=h.owner_id AND g2.ends_ms>?)
    AND NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=h.owner_id)`).bind(req.requestId,req.userId,req.invoiceId,at,at,at,at).first();
   return !!h&&h.quote_json===req.quote&&h.provider==='openai-responses'&&hash([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms])===req.holdDigest;
  }catch{return false;}
 };
}
