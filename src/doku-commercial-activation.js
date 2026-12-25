import {dokuPlan,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
// Candidate only. verifyPurchase must independently authenticate provider status
// and match an immutable server order. No sandbox evidence or browser input.
export function createCommercialActivation({db,verifyPurchase,enabled=false}={}){
 return async function activate(invoiceId){
  if(enabled!==true||typeof db?.batch!=='function'||typeof verifyPurchase!=='function')throw Error('activation disabled');
  if(typeof invoiceId!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(invoiceId))throw Error('invalid invoice');
  const p=await verifyPurchase(invoiceId);
  if(p?.environment!=='production'||p.status!=='paid'||p.invoiceId!==invoiceId||p.catalogVersion!==DOKU_CATALOG_VERSION||typeof p.accountId!=='string'||!/^\d{6,255}$/.test(p.accountId)||typeof p.providerReference!=='string'||!p.providerReference||p.providerReference.length>128||!Number.isSafeInteger(p.verifiedAtMs)||p.verifiedAtMs<0||p.verifiedAtMs>Number.MAX_SAFE_INTEGER-2592000000)throw Error('unverified purchase');
  const plan=dokuPlan(p.sku);
  if(p.currency!=='IDR'||p.amountIdr!==plan.amountIdr)throw Error('payment mismatch');
  // D1 batch is atomic. Duplicate or overlapping terms fail the entire batch.
  // Renewal scheduling and reversal handling are intentionally not enabled.
  const results=await db.batch([
   db.prepare('INSERT INTO doku_verified_purchase(invoice_id,account_id,provider_reference,catalog_version,sku,amount_idr,credits,verified_at_ms) VALUES(?,?,?,?,?,?,?,?)').bind(invoiceId,p.accountId,p.providerReference,DOKU_CATALOG_VERSION,p.sku,plan.amountIdr,plan.credits,p.verifiedAtMs),
   db.prepare('INSERT INTO doku_subscription_term(invoice_id,account_id,starts_at_ms,expires_at_ms) VALUES(?,?,?,?)').bind(invoiceId,p.accountId,p.verifiedAtMs,p.verifiedAtMs+2592000000)
  ]);
  if(!Array.isArray(results)||results.length!==2||results.some(r=>r.success!==true))throw Error('activation not confirmed');
  return {status:'recorded',invoiceId};
 };
}
