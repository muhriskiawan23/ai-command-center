// Isolated review candidate: atomic settlement and stuck-claim recovery. No live ledger writes.
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
import {screenDanaProductionBillingHandoff} from './dana-production-billing-handoff.js';
const out=result=>Object.freeze({result,authorization:'not_granted'});
export function createDanaProductionSettlement({db,mode,clock=Date.now}={}){
 if(mode!=='isolated-review'||typeof db?.prepare!=='function'||typeof db.batch!=='function')throw new TypeError('Isolated review database required');
 const settled=id=>db.prepare('SELECT invoice_id FROM dana_review_grant WHERE invoice_id=?').bind(id).first();
 return Object.freeze({async settle(invoiceId){
  try{
   if(await settled(invoiceId))return out('already_settled');
   const row=await db.prepare('SELECT evidence_json FROM dana_production_review_candidate WHERE invoice_id=?').bind(invoiceId).first();
   if(!row)return out('review_required');
   const c=JSON.parse(row.evidence_json),plan=officialPlan(c.sku);
   if(c.invoiceId!==invoiceId||c.catalogVersion!==BOR_OFFICIAL_CATALOG_VERSION||c.amountIdr!==Number(plan.priceIdr))return out('review_required');
   const now=clock();
   if(!Number.isSafeInteger(c.paidAtMs)||c.paidAtMs<0||!Number.isSafeInteger(now)||now<c.paidAtMs)return out('review_required');
   const period=plan.periodDays*86400000;
   const writes=await db.batch([
    db.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').bind(c.invoiceId,c.merchantId,c.providerReference,c.ownerId,c.sku),
    db.prepare('INSERT INTO dana_review_grant SELECT ?1,?2,?3,t,t+?4,?5 FROM (SELECT max(?5,COALESCE((SELECT max(ends_ms) FROM dana_review_grant WHERE owner_id=?2),0)) AS t)').bind(c.invoiceId,c.ownerId,plan.credits*1000,period,now)
   ]);
   if(!Array.isArray(writes)||writes.length!==2||writes.some(write=>write?.success!==true||!Number.isSafeInteger(write.meta?.changes)||write.meta.changes<1))return out('review_required');
   if(!(await settled(invoiceId)))return out('review_required');
   return out('settled');
  }catch{
   try{if(await settled(invoiceId))return out('already_settled');}catch{}
   return out('review_required');
  }
 }});
}
export async function recoverDanaStuckClaims({db,mode,findInvoice,queryPayment,retainCandidate,acquireLease,clock=Date.now,limit=20}){
 if(mode!=='isolated-review'||!Number.isInteger(limit)||limit<1||limit>100)throw new TypeError('Isolated review database required');
 const {results}=await db.prepare('SELECT c.* FROM dana_production_review_claim c LEFT JOIN dana_production_review_candidate k ON k.invoice_id=c.invoice_id LEFT JOIN dana_review_recovery l ON l.invoice_id=c.invoice_id WHERE k.invoice_id IS NULL AND NOT EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=c.invoice_id) AND (l.invoice_id IS NULL OR (l.next_ms<=? AND l.attempts<6)) ORDER BY COALESCE(l.next_ms,0),c.invoice_id LIMIT ?').bind(clock(),limit).all();
 const report=[];
 for(const r of results){
  let result='review_required';
  try{
   const key={attemptId:r.attempt_id,merchantId:r.merchant_id,providerReference:r.provider_reference};
   const invoice=await findInvoice(key);
   if(invoice?.invoiceId===r.invoice_id&&invoice.amountIdr===r.amount_idr&&
      invoice.environment==='production'&&invoice.provider==='dana'&&invoice.state==='pending'&&
      invoice.refundHold===false&&invoice.attemptId===key.attemptId&&invoice.merchantId===key.merchantId&&
      invoice.providerReference===key.providerReference){
    const lease=await acquireLease(r.invoice_id,clock());if(!lease)continue;
    const claim={result:'claimed',...key};
    const query=await queryPayment({invoice,claim});
    const notice={authenticated:true,authorization:'not_granted',requiresAuthoritativeQuery:true,status:'00',currency:'IDR',orderId:r.attempt_id,merchantId:r.merchant_id,providerReference:r.provider_reference,amount:r.amount_idr+'.00'};
    const candidate=screenDanaProductionBillingHandoff({notice,invoice,query,nowMs:clock()});
    if(candidate.result==='billing_review_candidate')result=(await retainCandidate(candidate,{token:lease.token,nowMs:clock()})).result;
   }
  }catch{}
  report.push({invoiceId:r.invoice_id,result});
 }
 return report;
}
export async function listDanaRetryExhausted(db,nowMs){return (await db.prepare('SELECT l.invoice_id FROM dana_review_recovery l WHERE l.attempts>=6 AND l.lease_until_ms<=? AND NOT EXISTS(SELECT 1 FROM dana_production_review_candidate k WHERE k.invoice_id=l.invoice_id)').bind(nowMs).all()).results;}
