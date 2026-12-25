// Internal server adapter only. Costs and operation IDs must come from trusted
// metering, not browser input. Requires attested commercial storage.
export function createCreditDebit({db,enabled=false,clock=Date.now}={}){
 return async function debit({accountId,operationId,credits}){
  if(enabled!==true||typeof db?.prepare!=='function')throw Error('debit disabled');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId)||typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(operationId)||!Number.isSafeInteger(credits)||credits<=0||credits>2500)throw Error('invalid debit');
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');
  const existing=()=>db.prepare('SELECT account_id,credits FROM doku_credit_usage WHERE operation_id=?').bind(operationId).first();
  const replay=row=>{if(row.account_id!==accountId||row.credits!==credits)throw Error('operation conflict');return {status:'already_recorded'};};
  const prior=await existing();if(prior)return replay(prior);
  try{
   const result=await db.prepare(`INSERT INTO doku_credit_usage(operation_id,invoice_id,account_id,credits,used_at_ms)
    SELECT ?,t.invoice_id,t.account_id,?,? FROM doku_subscription_term t
    WHERE t.account_id=? AND t.starts_at_ms<=? AND t.expires_at_ms>?
     AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
     AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition z WHERE z.old_invoice_id=t.invoice_id AND z.effective_at_ms<=?)
   `).bind(operationId,credits,now,accountId,now,now,now).run();
   if(result.success!==true)throw Error('debit unconfirmed');
   if(result.meta?.changes===1)return {status:'recorded'};
   if(result.meta?.changes===0)return {status:'no_active_term'};
   throw Error('debit unconfirmed');
  }catch{const row=await existing();if(row)return replay(row);throw Error('credit debit unavailable');}
 };
}
