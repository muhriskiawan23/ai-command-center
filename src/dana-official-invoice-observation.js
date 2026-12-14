import {BOR_OFFICIAL_CATALOG_VERSION,officialPlan} from './official-plan-catalog.js';
// Internal read-only evidence handoff. NEVER authenticates real money or grants credits.
// Requires refund-claim schema (0005). No legacy fallback: even an unresolved refund claim blocks new paid evidence.
const id=(s,n=64)=>typeof s==='string'&&s.length>=1&&s.length<=n&&/^[A-Za-z0-9._-]+$/.test(s);
const hold=()=>Object.freeze({result:'review_required',sandbox:true,authorization:'not_granted'});
// Fixed official list amounts as of catalog-20261209; must match trusted billing invoice.
// No callback body, browser price or caller-provided provider reference is accepted.
export function screenOfficialDanaObservation(row,expected){
 if(!expected||!['basic','pro'].includes(expected.sku)||expected.catalogVersion!==BOR_OFFICIAL_CATALOG_VERSION||!id(expected.invoiceId)||!id(expected.ownerId)||!id(expected.merchantId)||!id(expected.clientId,36))return hold();
 const amount=Number(officialPlan(expected.sku).priceIdr);
 if(!row||row.invoice_id!==expected.invoiceId||row.owner_id!==expected.ownerId||row.merchant_id!==expected.merchantId||row.client_id!==expected.clientId||row.amount_idr!==amount||row.invoice_amount!==amount||row.state!=='matched_paid_candidate'||row.notice_status!=='00'||row.attempt_state!=='reference_bound'||!id(row.attempt_id)||!id(row.provider_reference)||!['hosted','qris'].includes(row.mode)||row.other_attempts!==0||row.refund_claims!==0)return hold();
 if(![row.paid_at_ms,row.created_at,row.invoice_created,row.invoice_expiry,row.attempt_expiry,row.claimed_at,row.completed_at].every(Number.isSafeInteger)||row.paid_at_ms<Math.max(row.created_at,row.invoice_created)||row.paid_at_ms>=Math.min(row.invoice_expiry,row.attempt_expiry)||row.paid_at_ms>row.claimed_at||row.completed_at<row.claimed_at)return hold();
 return Object.freeze({result:'official_invoice_observation',sandbox:true,authorization:'not_granted',requiresAtomicSettlement:true,invoiceId:row.invoice_id,ownerId:row.owner_id,attemptId:row.attempt_id,merchantId:row.merchant_id,clientId:row.client_id,providerReference:row.provider_reference,amountIdr:amount,paidAtMs:row.paid_at_ms,invoiceIssuedAtMs:row.invoice_created,invoiceExpiresAtMs:row.invoice_expiry,attemptExpiresAtMs:row.attempt_expiry,completedAtMs:row.completed_at,mode:row.mode,catalogVersion:expected.catalogVersion});
}
export async function readOfficialDanaObservation(db,expected){
 try{
  if(!expected||!id(expected.invoiceId)||!id(expected.ownerId)||!id(expected.merchantId)||!id(expected.clientId,36))return hold();
  const row=await db.prepare(`SELECT q.*,a.invoice_id,a.mode,a.state AS attempt_state,a.created_at,a.expires_at AS attempt_expiry,i.owner_id,i.amount_idr AS invoice_amount,i.created_at AS invoice_created,i.expires_at AS invoice_expiry,(SELECT count(*) FROM dana_sandbox_attempts b WHERE b.invoice_id=i.id AND b.id<>a.id AND b.state<>'prepared') AS other_attempts,(SELECT count(*) FROM dana_sandbox_refund_claims r WHERE r.invoice_id=i.id) AS refund_claims FROM dana_sandbox_notify_queries q JOIN dana_sandbox_attempts a ON a.id=q.attempt_id AND a.merchant_id=q.merchant_id AND a.client_id=q.client_id AND a.provider_reference=q.provider_reference JOIN dana_sandbox_invoices i ON i.id=a.invoice_id WHERE i.id=? AND i.owner_id=? AND q.merchant_id=? AND q.client_id=? AND q.state='matched_paid_candidate' ORDER BY q.attempt_id LIMIT 1`).bind(expected.invoiceId,expected.ownerId,expected.merchantId,expected.clientId).first();
  return screenOfficialDanaObservation(row,expected);
 }catch{return hold()}
}
