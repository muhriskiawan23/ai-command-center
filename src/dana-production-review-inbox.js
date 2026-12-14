// Isolated review inbox adapter; does not read or write the live billing ledger.
// The caller must provide a separately provisioned, reviewed evaluation binding.
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted'});
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const keys=['merchantId','attemptId','providerReference','invoiceId'];
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<253399708799999-900000;
export function createDanaProductionReviewInbox({db,mode}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function')throw new TypeError('Isolated review database required');
 return Object.freeze({
 async claimNotice({invoice,notice}={}){
  try{
   if(!invoice||!notice||notice.authenticated!==true||notice.authorization!=='not_granted'||notice.status!=='00'||notice.currency!=='IDR'||notice.requiresAuthoritativeQuery!==true||invoice.environment!=='production'||invoice.provider!=='dana'||invoice.state!=='pending'||invoice.refundHold!==false||!keys.every(k=>validId(invoice[k]))||!Number.isSafeInteger(invoice.amountIdr)||invoice.amountIdr<=0||notice.orderId!==invoice.attemptId||notice.merchantId!==invoice.merchantId||notice.providerReference!==invoice.providerReference||notice.amount!==String(invoice.amountIdr)+'.00')return hold();
   const values=keys.map(k=>invoice[k]).concat(invoice.amountIdr);
   const w=await db.prepare('INSERT INTO dana_production_review_claim(merchant_id,attempt_id,provider_reference,invoice_id,amount_idr) VALUES(?,?,?,?,?)').bind(...values).run();
   if(w?.success!==true||w.meta?.changes!==1)return hold();
   const r=await db.prepare('SELECT merchant_id,attempt_id,provider_reference,invoice_id,amount_idr FROM dana_production_review_claim WHERE invoice_id=?').bind(invoice.invoiceId).first();
   if(!r||['merchant_id','attempt_id','provider_reference','invoice_id','amount_idr'].some((k,i)=>r[k]!==values[i]))return hold();
   return Object.freeze({result:'claimed',attemptId:invoice.attemptId,providerReference:invoice.providerReference,authorization:'not_granted'});
  }catch{return hold();}
 },
 async acquireLease(invoiceId,nowMs){
  if(!validId(invoiceId)||!time(nowMs))return null;
  const token=crypto.randomUUID();
  const w=await db.prepare(`INSERT INTO dana_review_recovery(invoice_id,attempts,lease_until_ms,next_ms,token)
 SELECT ?1,1,?2+60000,?2+60000,?3 WHERE EXISTS(SELECT 1 FROM dana_production_review_claim WHERE invoice_id=?1) AND NOT EXISTS(SELECT 1 FROM dana_production_review_candidate WHERE invoice_id=?1) AND NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=?1)
 ON CONFLICT(invoice_id) DO UPDATE SET attempts=attempts+1,lease_until_ms=?2+60000,next_ms=?2+min(60000<<attempts,900000),token=?3 WHERE lease_until_ms<=?2 AND next_ms<=?2 AND attempts<6`).bind(invoiceId,nowMs,token).run();
  if(w?.success!==true||w.meta?.changes!==1)return null;
  const r=await db.prepare('SELECT token,lease_until_ms FROM dana_review_recovery WHERE invoice_id=?').bind(invoiceId).first();
  return r?.token===token&&r.lease_until_ms===nowMs+60000?Object.freeze({token}):null;
 },
 async retainCandidate(candidate,fence){
  try{
   if(candidate?.result!=='billing_review_candidate'||candidate.authorization!=='not_granted'||candidate.commercialEntitlement!==false||candidate.requiresAtomicSettlement!==true||!keys.every(k=>validId(candidate[k]))||!validId(fence?.token)||!time(fence?.nowMs))return hold();
   const raw=JSON.stringify(candidate);
   if(raw.length>8192)return hold();
   const w=await db.prepare('INSERT INTO dana_production_review_candidate(invoice_id,merchant_id,attempt_id,provider_reference,evidence_json) SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM dana_review_recovery WHERE invoice_id=?1 AND token=?6 AND lease_until_ms>?7) AND NOT EXISTS(SELECT 1 FROM dana_review_hold WHERE invoice_id=?1)').bind(candidate.invoiceId,candidate.merchantId,candidate.attemptId,candidate.providerReference,raw,fence.token,fence.nowMs).run();
   if(w?.success!==true||w.meta?.changes!==1)return hold();
   const r=await db.prepare('SELECT invoice_id,merchant_id,attempt_id,provider_reference,evidence_json FROM dana_production_review_candidate WHERE invoice_id=?').bind(candidate.invoiceId).first();
   if(!r||r.invoice_id!==candidate.invoiceId||r.merchant_id!==candidate.merchantId||r.attempt_id!==candidate.attemptId||r.provider_reference!==candidate.providerReference||r.evidence_json!==raw)return hold();
   return Object.freeze({result:'retained',invoiceId:candidate.invoiceId,attemptId:candidate.attemptId,providerReference:candidate.providerReference,authorization:'not_granted'});
  }catch{return hold();}
 }});
}
