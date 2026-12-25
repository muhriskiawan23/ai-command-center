// Candidate read adapter; requires independently attested commercial database.
// Never bind to the sandbox ledger or enable production from this module.
export function createCommercialSubscriptionReader({db,attested=false,clock=Date.now}={}){
 if(attested!==true||typeof db?.prepare!=='function')throw new Error('commercial storage unavailable');
 return async function readSubscription(accountId){
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId))throw new Error('invalid owner');
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0)throw new Error('invalid clock');
  const row=await db.prepare(`SELECT t.account_id,t.starts_at_ms,t.expires_at_ms,p.sku,
 p.credits AS total, COALESCE((SELECT SUM(u.credits) FROM doku_credit_usage u WHERE u.invoice_id=t.invoice_id),0) AS used,
 COALESCE((SELECT SUM(r.credits) FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE r.invoice_id=t.invoice_id AND x.operation_id IS NULL),0) AS reserved
 FROM doku_subscription_term t JOIN doku_verified_purchase p USING(invoice_id,account_id)
 WHERE t.account_id=? AND t.starts_at_ms<=? AND t.expires_at_ms>?
 AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
 LIMIT 1`).bind(accountId,now,now).first();
  if(!row)return null;
  const remaining=row.total-row.used-row.reserved;
  if(![row.total,row.used,row.reserved,remaining].every(v=>Number.isSafeInteger(v)&&v>=0)||row.total!==(row.sku==='basic'?1000:2500))throw Error('invalid ledger balance');
  if(row.account_id!==accountId||!['basic','pro'].includes(row.sku)||!Number.isSafeInteger(remaining)||remaining<0||remaining>(row.sku==='basic'?1000:2500))throw new Error('invalid subscription');
  return {accountId,sku:row.sku,status:'active',startsAtMs:row.starts_at_ms,expiresAtMs:row.expires_at_ms,creditsRemaining:remaining,creditsTotal:row.total,creditsUsed:row.used,creditsReserved:row.reserved};
 };
}
