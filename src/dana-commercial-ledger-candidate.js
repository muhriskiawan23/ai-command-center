// Isolated QA only; never mount or use live credentials. verifyReversal must be
// a trusted server adapter, never a browser supplied object. No live DANA ACK.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(x);
const out=result=>Object.freeze({result,authorization:'not_granted',commercialEntitlement:false,providerAck:false});
export function createDanaCommercialLedgerCandidate({db,mode,merchantId,verifyReversal,clock=Date.now}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function'||typeof db.batch!=='function'||!id(merchantId)||typeof verifyReversal!=='function'||typeof clock!=='function')throw new TypeError('Isolated ledger required');
 const receipt=invoiceId=>db.prepare('SELECT * FROM dana_ledger_receipt WHERE invoice_id=? AND merchant_id=?').bind(invoiceId,merchantId).first();
 const saved=invoiceId=>db.prepare('SELECT * FROM dana_ledger_reversal WHERE invoice_id=?').bind(invoiceId).first();
 const matches=(row,e)=>row?.invoice_id===e.invoiceId&&row.event_id===e.eventId&&row.kind===e.kind&&row.amount_idr===e.amountIdr&&row.reversed_ms===e.reversedMs;
 return Object.freeze({async recordReversal(invoiceId){
  try{
   if(!id(invoiceId))return out('review_required');
   const r=await receipt(invoiceId);if(!r)return out('review_required');
   const e=await verifyReversal(Object.freeze({invoiceId,merchantId,providerReference:r.provider_reference,amountIdr:r.amount_idr}));
   const now=clock();
   if(e?.authenticated!==true||e.authoritative!==true||e.invoiceId!==invoiceId||e.merchantId!==merchantId||e.providerReference!==r.provider_reference||e.amountIdr!==r.amount_idr||!id(e.eventId)||!['refund','chargeback'].includes(e.kind)||!Number.isSafeInteger(e.reversedMs)||!Number.isSafeInteger(now)||e.reversedMs<r.settled_ms||e.reversedMs>now)return out('review_required');
   const prior=await saved(invoiceId);
   if(prior)return out(matches(prior,e)?'already_recorded':'review_required');
   try{
    const w=await db.batch([db.prepare('INSERT INTO dana_ledger_reversal SELECT r.invoice_id,?2,?3,?4,?5,COALESCE((SELECT sum(units) FROM dana_review_usage WHERE invoice_id=r.invoice_id),0) FROM dana_ledger_receipt r WHERE r.invoice_id=?1 AND r.merchant_id=?6').bind(invoiceId,e.eventId,e.kind,e.amountIdr,e.reversedMs,merchantId)]);
    if(!Array.isArray(w)||w.length!==1||w[0]?.success!==true||!Number.isSafeInteger(w[0].meta?.changes)||w[0].meta.changes<1)return out('review_required');
    return out(matches(await saved(invoiceId),e)?'reversal_recorded':'review_required');
   }catch{return out(matches(await saved(invoiceId),e)?'already_recorded':'review_required');}
  }catch{return out('review_required');}
 }});
}
