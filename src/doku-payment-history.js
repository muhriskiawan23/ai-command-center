// Read-only history of verified purchases, not a complete payment lifecycle.
// Never expose provider references, raw notifications or another owner's rows.
export function createPaymentHistoryReader({db,enabled=false,storageAttested=false}={}){
 return async function history(accountId,{limit=20,beforeMs=Number.MAX_SAFE_INTEGER,beforeInvoice='~'}={}){
  if(enabled!==true||storageAttested!==true||typeof db?.prepare!=='function')throw Error('history disabled');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId)||!Number.isSafeInteger(limit)||limit<1||limit>50||!Number.isSafeInteger(beforeMs)||beforeMs<0||typeof beforeInvoice!=='string'||!(/^[A-Za-z0-9]{16,30}$/.test(beforeInvoice)||beforeInvoice==='~'))throw Error('invalid history query');
  const result=await db.prepare(`SELECT invoice_id,sku,amount_idr,credits,verified_at_ms,
 EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=p.invoice_id) AS refunded
 FROM doku_verified_purchase p WHERE account_id=? AND
 (verified_at_ms<? OR (verified_at_ms=? AND invoice_id<?))
 ORDER BY verified_at_ms DESC,invoice_id DESC LIMIT ?`).bind(accountId,beforeMs,beforeMs,beforeInvoice,limit+1).all();
  if(result.success!==true||!Array.isArray(result.results)||result.results.length>limit+1)throw Error('history unavailable');
  const items=result.results.slice(0,limit).map(r=>{
   if(!/^[A-Za-z0-9]{16,30}$/.test(r.invoice_id)||!Number.isSafeInteger(r.verified_at_ms)||r.verified_at_ms<0||!((r.sku==='basic'&&r.amount_idr===91771&&r.credits===1000)||(r.sku==='pro'&&r.amount_idr===220508&&r.credits===2500)))throw Error('invalid purchase record');
   return {invoiceId:r.invoice_id,sku:r.sku,amountIdr:r.amount_idr,currency:'IDR',credits:r.credits,verifiedAtMs:r.verified_at_ms,status:r.refunded?'refunded':'payment_verified'};
  });
  const last=items.at(-1);
  return {items,next:result.results.length>limit?{beforeMs:last.verifiedAtMs,beforeInvoice:last.invoiceId}:null};
 };
}
