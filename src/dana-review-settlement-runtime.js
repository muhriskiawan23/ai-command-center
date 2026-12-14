// Internal QA composition only. Never mount as a live provider endpoint.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const result=state=>Object.freeze({result:state,authorization:'not_granted',commercialEntitlement:false,providerAck:false});
const eligible=` FROM dana_review_invoice i JOIN dana_production_review_candidate c ON c.invoice_id=i.invoice_id
 WHERE i.merchant_id=? AND i.client_id=? AND c.merchant_id=i.merchant_id AND c.attempt_id=i.attempt_id AND c.provider_reference=i.provider_reference
 AND NOT EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=i.invoice_id)`;
export function createDanaReviewSettlementRuntime({mode,db,merchantId,clientId,reconciler,settlement}={}){
 if(mode!=='isolated-review'||!db?.prepare||!id(merchantId)||!id(clientId)||typeof reconciler?.reconcile!=='function'||typeof settlement?.settle!=='function')throw new TypeError('Isolated review runtime required');
 async function settle(id){
  const r=await settlement.settle(id);
  return r?.authorization==='not_granted'&&['settled','already_settled'].includes(r.result)?result('review_settlement_recorded'):result('review_required');
 }
 return Object.freeze({async reconcile(notice){
  try{
   if(notice?.authenticated!==true||notice.authorization!=='not_granted'||notice.requiresAuthoritativeQuery!==true||notice.status!=='00'||notice.currency!=='IDR'||notice.merchantId!==merchantId||!id(notice.orderId)||!id(notice.providerReference)||typeof notice.amount!=='string'||!/^\d{1,16}\.00$/.test(notice.amount))return result('review_required');
   // Only the trusted verifier and reconciliation adapter may supply notice/evidence.
   await reconciler.reconcile(notice);
   const row=await db.prepare('SELECT i.invoice_id,i.amount_idr'+eligible+' AND i.attempt_id=? AND i.provider_reference=?').bind(merchantId,clientId,notice.orderId,notice.providerReference).first();
   if(!row||!id(row.invoice_id)||notice.amount!==String(row.amount_idr)+'.00')return result('review_required');
   return await settle(row.invoice_id);
  }catch{return result('review_required');}
 },async recoverRetained(limit=20){
  if(!Number.isInteger(limit)||limit<1||limit>50)throw new TypeError('Invalid recovery limit');
  // A bounded operator-triggered sweep; does not query DANA or acknowledge callbacks.
  const rows=await db.prepare('SELECT i.invoice_id'+eligible+' AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=i.invoice_id) ORDER BY i.issued_ms,i.invoice_id LIMIT ?').bind(merchantId,clientId,limit).all();
  if(rows?.success!==true||!Array.isArray(rows.results))throw new Error('Recovery read failed');
  const report=[];
  for(const row of rows.results){try{if(!id(row.invoice_id))throw Error();report.push(await settle(row.invoice_id));}catch{report.push(result('review_required'));}}
  return report;
 }});
}
