// Isolated review inbox adapter; does not read or write the live billing ledger.
// The caller must provide a separately provisioned, reviewed evaluation binding.
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted'});
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const keys=['merchantId','attemptId','providerReference','invoiceId'];
export function createDanaProductionReviewInbox({db,mode}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function')throw new TypeError('Isolated review database required');
 return Object.freeze({
 async claimNotice({invoice,notice}={}){
  try{
   if(!invoice||!notice||notice.authenticated!==true||notice.authorization!=='not_granted'||notice.status!=='00'||notice.currency!=='IDR'||notice.requiresAuthoritativeQuery!==true||invoice.environment!=='production'||invoice.provider!=='dana'||invoice.state!=='pending'||invoice.refundHold!==false||!keys.every(k=>validId(invoice[k]))||!Number.isSafeInteger(invoice.amountIdr)||invoice.amountIdr<=0||notice.orderId!==invoice.attemptId||notice.merchantId!==invoice.merchantId||notice.providerReference!==invoice.providerReference||notice.amount!==String(invoice.amountIdr)+'.00')return hold();
   const values=keys.map(k=>invoice[k]).concat(invoice.amountIdr);
   const w=await db.prepare('INSERT INTO dana_production_review_claim(merchant_id,attempt_id,provider_reference,invoice_id,amount_idr) VALUES(?,?,?,?,?)').bind(...values).run();
   if(w?.meta?.changes!==1)return hold();
   const r=await db.prepare('SELECT merchant_id,attempt_id,provider_reference,invoice_id,amount_idr FROM dana_production_review_claim WHERE invoice_id=?').bind(invoice.invoiceId).first();
   if(!r||['merchant_id','attempt_id','provider_reference','invoice_id','amount_idr'].some((k,i)=>r[k]!==values[i]))return hold();
   return Object.freeze({result:'claimed',attemptId:invoice.attemptId,providerReference:invoice.providerReference,authorization:'not_granted'});
  }catch{return hold();}
 },
 async retainCandidate(candidate){
  try{
   if(candidate?.result!=='billing_review_candidate'||candidate.authorization!=='not_granted'||candidate.commercialEntitlement!==false||candidate.requiresAtomicSettlement!==true||!keys.every(k=>validId(candidate[k])))return hold();
   const raw=JSON.stringify(candidate);
   if(raw.length>8192)return hold();
   const w=await db.prepare('INSERT INTO dana_production_review_candidate(invoice_id,merchant_id,attempt_id,provider_reference,evidence_json) VALUES(?,?,?,?,?)').bind(candidate.invoiceId,candidate.merchantId,candidate.attemptId,candidate.providerReference,raw).run();
   if(w?.meta?.changes!==1)return hold();
   const r=await db.prepare('SELECT invoice_id,merchant_id,attempt_id,provider_reference,evidence_json FROM dana_production_review_candidate WHERE invoice_id=?').bind(candidate.invoiceId).first();
   if(!r||r.invoice_id!==candidate.invoiceId||r.merchant_id!==candidate.merchantId||r.attempt_id!==candidate.attemptId||r.provider_reference!==candidate.providerReference||r.evidence_json!==raw)return hold();
   return Object.freeze({result:'retained',invoiceId:candidate.invoiceId,attemptId:candidate.attemptId,providerReference:candidate.providerReference,authorization:'not_granted'});
  }catch{return hold();}
 }});
}
