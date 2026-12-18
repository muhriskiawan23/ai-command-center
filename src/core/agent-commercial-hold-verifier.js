// Production-shaped, read-only hold attestation for the bounded Agent adapter.
// Never creates a hold, invokes a model or settles credits. Commercial mode
// and the separately authorized Agent pilot must both be enabled.
import {sha256Hex} from '../http.js';
import {getDanaCommercialAccountContext} from '../dana-commercial-notify-runtime.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
export const activeAgentHoldSql=`SELECT h.request_id,h.invoice_id,h.owner_id,h.provider,h.model,h.rate_version,h.modality,h.quote_json,h.max_units,h.held_ms
 FROM dana_review_meter_hold h JOIN bor_commercial_credit_lots l ON l.order_id=h.invoice_id AND l.user_id=h.owner_id
 JOIN dana_review_meter_balance b ON b.invoice_id=h.invoice_id AND b.owner_id=h.owner_id
 WHERE h.request_id=? AND h.owner_id=? AND h.invoice_id=? AND h.held_ms<=?
 AND l.starts_ms<=? AND l.ends_ms>? AND l.settled_ms<=?
 AND h.provider='openai-responses' AND h.modality='text'
 AND b.held_units>=h.max_units AND b.grant_units>=b.held_units+b.spent_units
 AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)
 AND NOT EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id)
 AND NOT EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold x ON x.invoice_id=g.invoice_id WHERE g.owner_id=h.owner_id AND g.ends_ms>?)
 AND NOT EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=h.owner_id)
 AND NOT EXISTS(SELECT 1 FROM dana_commercial_term_replacement x WHERE x.prior_invoice=h.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders u JOIN dana_commercial_upgrade_offers q ON q.offer_id=u.offer_id
 WHERE q.source_term=h.invoice_id AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure c WHERE c.invoice_id=u.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure c WHERE c.invoice_id=u.invoice_id))
 LIMIT 2`;
export function createCommercialAgentHoldVerifier(env,{clock=Date.now}={}){
 if(typeof clock!=='function')throw Error('agent_hold_clock_invalid');
 const enabled=()=>env?.DANA_COMMERCIAL_MODE==='production-authorized-v1'&&env.BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED==='true';
 return async req=>{
  try{
   if(!enabled()||!/^agent:[a-f0-9]{64}$/.test(req?.requestId??'')||!/^\d{6,64}$/.test(req.userId??'')||!id(req.invoiceId)||!hex(req.holdDigest)||!pos(req.now)||typeof req.quote!=='string'||req.quote.length>4096)return false;
   const at=clock();if(!pos(at)||at<req.now||at-req.now>60000)return false;
   const quote=JSON.parse(req.quote);
   if(quote.provider!=='openai-responses'||quote.modality!=='text'||!pos(quote.maxUnitsCost)||quote.maxUnitsCost>2000000||
    !pos(quote.inputBound)||quote.inputBound>16384||!pos(quote.outputBound)||quote.outputBound>4096||
    !pos(quote.inputMicroUsdPerMillion)||!pos(quote.outputMicroUsdPerMillion)||
    !/^task-budget:[a-f0-9]{64}$/.test(quote.operationKey??'')||!hex(quote.proposalDigest)||!hex(quote.pricingDigest))return false;
   if(req.requestId!=='agent:'+await sha256Hex(JSON.stringify(['commercial-agent-request-v1',quote.operationKey])))return false;
   const {db}=await getDanaCommercialAccountContext(env);
   const read=async now=>{
    const q=await db.prepare(activeAgentHoldSql).bind(req.requestId,req.userId,req.invoiceId,now,now,now,now,now).all();
    const h=q?.success===true&&q.results?.length===1?q.results[0]:null;
    if(!h||h.quote_json!==req.quote||h.model!==quote.model||h.rate_version!==quote.version||h.max_units!==quote.maxUnitsCost)return null;
    return await sha256Hex(JSON.stringify([h.request_id,h.invoice_id,h.owner_id,h.quote_json,h.max_units,h.held_ms]))===req.holdDigest?h:null;
   };
   const first=await read(at),end=clock();
   if(!first||!enabled()||!pos(end)||end<at||end-req.now>60000)return false;
   const second=await read(end);
   return !!second&&JSON.stringify(first)===JSON.stringify(second)&&enabled();
  }catch{return false;}
 };
}
