import {dokuPlan,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
// Production activation candidate. Provider evidence must be independently verified
// and matched to the immutable server order before this function is called.
export function createCommercialActivation({db,verifyPurchase,enabled=false}={}){
 return async function activate(invoiceId){
  if(enabled!==true||typeof db?.batch!=='function'||typeof verifyPurchase!=='function')throw Error('activation disabled');
  if(typeof invoiceId!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(invoiceId))throw Error('invalid invoice');
  const p=await verifyPurchase(invoiceId);
  if(p?.environment!=='production'||p.status!=='paid'||p.invoiceId!==invoiceId||
   p.catalogVersion!==DOKU_CATALOG_VERSION||typeof p.accountId!=='string'||!/^\d{6,255}$/.test(p.accountId)||
   typeof p.providerReference!=='string'||!p.providerReference||p.providerReference.length>128||
   !Number.isSafeInteger(p.verifiedAtMs)||p.verifiedAtMs<0||p.verifiedAtMs>Number.MAX_SAFE_INTEGER-2592000000)
   throw Error('unverified purchase');
  const plan=dokuPlan(p.sku);
  if(p.currency!=='IDR'||p.amountIdr!==plan.amountIdr)throw Error('payment mismatch');
  const now=p.verifiedAtMs,termMs=plan.periodDays*86400000;
  const results=await db.batch([
   db.prepare("UPDATE doku_subscription_schedule SET status='applied' WHERE account_id=? AND status='scheduled' AND effective_at_ms<=?").bind(p.accountId,now),
   db.prepare('INSERT INTO doku_verified_purchase(invoice_id,account_id,provider_reference,catalog_version,sku,amount_idr,credits,verified_at_ms) VALUES(?,?,?,?,?,?,?,?)')
    .bind(invoiceId,p.accountId,p.providerReference,DOKU_CATALOG_VERSION,p.sku,plan.amountIdr,plan.credits,now),
   db.prepare(`INSERT INTO doku_subscription_transition(old_invoice_id,new_invoice_id,account_id,effective_at_ms,kind)
    SELECT t.invoice_id,?,t.account_id,?,'upgrade' FROM doku_subscription_term t
    JOIN doku_verified_purchase oldp USING(invoice_id,account_id)
    WHERE t.account_id=? AND oldp.sku='basic' AND t.starts_at_ms<=? AND t.expires_at_ms>?
     AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
     AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id)
     AND ?='pro' LIMIT 1`).bind(invoiceId,now,p.accountId,now,now,p.sku),
   db.prepare(`INSERT INTO doku_subscription_term(invoice_id,account_id,starts_at_ms,expires_at_ms)
    SELECT ?,?,s,s+? FROM (
     SELECT COALESCE((SELECT MAX(t.expires_at_ms) FROM doku_subscription_term t
      WHERE t.account_id=? AND t.expires_at_ms>?
       AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
       AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.old_invoice_id=t.invoice_id AND x.effective_at_ms<=?)
     ),?) AS s
    )`).bind(invoiceId,p.accountId,termMs,p.accountId,now,now,now),
   db.prepare(`INSERT INTO doku_subscription_schedule(schedule_id,account_id,source_invoice_id,target_invoice_id,target_sku,effective_at_ms,kind,status,created_at_ms)
    SELECT 'schedule:'||target.invoice_id,target.account_id,source.invoice_id,target.invoice_id,tp.sku,target.starts_at_ms,
     CASE WHEN sp.sku=tp.sku THEN 'renewal' ELSE 'downgrade' END,'scheduled',?
    FROM doku_subscription_term target
    JOIN doku_verified_purchase tp ON tp.invoice_id=target.invoice_id AND tp.account_id=target.account_id
    JOIN doku_subscription_term source ON source.account_id=target.account_id AND source.expires_at_ms=target.starts_at_ms
    JOIN doku_verified_purchase sp ON sp.invoice_id=source.invoice_id AND sp.account_id=source.account_id
    WHERE target.invoice_id=? AND target.starts_at_ms>?
     AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition x WHERE x.new_invoice_id=target.invoice_id)
    ORDER BY source.starts_at_ms DESC LIMIT 1`).bind(now,invoiceId,now)
  ]);
  if(!Array.isArray(results)||results.some(r=>r?.success!==true))throw Error('activation not confirmed');
  return {status:'recorded',invoiceId};
 };
}
