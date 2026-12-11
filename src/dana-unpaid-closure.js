// Isolated review only. verifyFinalUnpaid is a trusted server dependency, not a
// browser input. No provider status mapping or live credential use is supplied.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(x);
const out=result=>Object.freeze({result,authorization:'not_granted',commercialEntitlement:false,providerAck:false});
export function createDanaUnpaidClosure({db,mode,merchantId,clientId,verifyFinalUnpaid,clock=Date.now}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function'||!id(merchantId)||!id(clientId)||typeof verifyFinalUnpaid!=='function'||typeof clock!=='function')throw new TypeError('Isolated closure required');
 const saved=invoiceId=>db.prepare('SELECT * FROM dana_review_unpaid_closure WHERE invoice_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,merchantId,clientId).first();
 const matches=(r,e)=>r?.invoice_id===e.invoiceId&&r.merchant_id===e.merchantId&&r.client_id===e.clientId&&r.attempt_id===e.attemptId&&r.provider_reference===e.providerReference&&r.amount_idr===e.amountIdr&&r.evidence_id===e.evidenceId&&Number.isSafeInteger(r.verified_ms)&&r.verified_ms<=e.verifiedMs;
 return Object.freeze({async close(invoiceId){
  try{
   if(!id(invoiceId))return out('review_required');
   const i=await db.prepare('SELECT * FROM dana_review_invoice WHERE invoice_id=? AND merchant_id=? AND client_id=?').bind(invoiceId,merchantId,clientId).first();
   const started=clock();
   if(!i||!id(i.provider_reference)||!Number.isSafeInteger(started)||started<i.expires_ms)return out('review_required');
   const e=await verifyFinalUnpaid(Object.freeze({invoiceId,merchantId,clientId,attemptId:i.attempt_id,providerReference:i.provider_reference,amountIdr:i.amount_idr,mode:i.mode}));
   const now=clock();
   if(e?.authenticated!==true||e.authoritative!==true||e.status!=='terminal_unpaid'||e.paymentImpossible!==true||e.invoiceId!==invoiceId||e.merchantId!==merchantId||e.clientId!==clientId||e.attemptId!==i.attempt_id||e.providerReference!==i.provider_reference||e.amountIdr!==i.amount_idr||e.mode!==i.mode||!id(e.evidenceId)||!Number.isSafeInteger(e.verifiedMs)||!Number.isSafeInteger(now)||e.verifiedMs<i.expires_ms||e.verifiedMs>now)return out('review_required');
   const prior=await saved(invoiceId);
   if(prior)return out(matches(prior,e)?'already_closed':'review_required');
   try{
    const w=await db.prepare('INSERT INTO dana_review_unpaid_closure VALUES(?,?,?,?,?,?,?,?)').bind(invoiceId,merchantId,clientId,i.attempt_id,i.provider_reference,i.amount_idr,e.evidenceId,e.verifiedMs).run();
    if(w?.success!==true||!Number.isSafeInteger(w.meta?.changes)||w.meta.changes<1)return out('review_required');
    return out(matches(await saved(invoiceId),e)?'closed':'review_required');
   }catch{return out(matches(await saved(invoiceId),e)?'already_closed':'review_required');}
  }catch{return out('review_required');}
 }});
}
