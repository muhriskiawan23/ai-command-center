// Read-only proposed corrections for FULL synthetic reversals. No posting or cash movement.
import {projectSubscriptionFinance,quoteSubscription} from './company-finance-projection-offline.js';
import {BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799999;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
export function proposeOfficialReversalCorrection({record,reversal}){
 const q=quoteSubscription(record?.quote??{});
 const p=record.payment,t=record.term,r=reversal;
 if(q.plan.version!==BOR_OFFICIAL_CATALOG_VERSION||q.amountIdr!==record.quote.amountIdr||
 !r||r.source!=='synthetic_reversal_fixture'||!['refund','chargeback'].includes(r.kind)||
 r.order_id!==q.orderId||r.user_id!==q.userId||r.original_ref!==p?.reference||!id(r.reversal_ref)||
 r.reversal_ref===r.original_ref||!Number.isSafeInteger(r.amount_idr)||String(r.amount_idr)!==q.amountIdr||
 !time(r.observed_ms)||!time(p?.paidAtMs)||r.observed_ms<p.paidAtMs)throw Error('unmatched full reversal');
 // Existing projection validates exact historical price, synthetic payment and term.
 const snapshot=projectSubscriptionFinance({records:[record],asOfMs:r.observed_ms});
 const gross=BigInt(snapshot.collectedQuoteMicroUsd),earned=BigInt(snapshot.earnedMicroUsd),deferred=BigInt(snapshot.deferredMicroUsd);
 if(gross<=0n||earned+deferred!==gross||t.endMs-t.startMs!==2592000000)throw Error('invalid correction basis');
 const lines=[];
 if(deferred>0n)lines.push({account:'deferred_subscription_revenue',debitMicroUsd:String(deferred),creditMicroUsd:'0'});
 if(earned>0n)lines.push({account:'subscription_revenue_reversal',debitMicroUsd:String(earned),creditMicroUsd:'0'});
 lines.push({account:'reversal_clearing_review',debitMicroUsd:'0',creditMicroUsd:String(gross)});
 return Object.freeze({mode:'synthetic_proposed_correction_only',orderId:q.orderId,reference:r.reversal_ref,kind:r.kind,effectiveAtMs:r.observed_ms,
 originalAmountIdr:q.amountIdr,grossMicroUsd:String(gross),earnedReversalMicroUsd:String(earned),deferredReversalMicroUsd:String(deferred),
 lines:Object.freeze(lines.map(x=>Object.freeze(x))),stopRecognitionAtMs:r.observed_ms,postingAuthorized:false,bankCashMovementVerified:false,
 requiresClosedPeriodReview:true});
}
export async function readOfficialReversalCorrections(db,{asOfMs}={}){
 if(!time(asOfMs))throw Error('invalid report time');
 const result=await db.prepare("SELECT v.*,r.record_json FROM company_official_reversal_fixture v JOIN company_subscription_receipt_fixture r ON r.order_id=v.order_id AND r.user_id=v.user_id AND r.receipt_ref=v.original_ref WHERE v.observed_ms<=? ORDER BY v.observed_ms,v.order_id LIMIT 10001").bind(asOfMs).all();
 if(!Array.isArray(result?.results)||result.results.length>10000)throw Error('bounded corrections required');
 const seen=new Set(),refs=new Set();let gross=0n,earned=0n,deferred=0n;const corrections=[];
 for(const row of result.results){
  if(typeof row.record_json!=='string'||row.record_json.length>16384)throw Error('invalid receipt');
  const c=proposeOfficialReversalCorrection({record:JSON.parse(row.record_json),reversal:row});
  if(c.effectiveAtMs>asOfMs||seen.has(c.orderId)||refs.has(c.reference))throw Error('duplicate or future correction');
  seen.add(c.orderId);refs.add(c.reference);gross+=BigInt(c.grossMicroUsd);earned+=BigInt(c.earnedReversalMicroUsd);deferred+=BigInt(c.deferredReversalMicroUsd);corrections.push(c);
 }
 return {mode:'synthetic_proposed_correction_only',asOfMs,correctionCount:corrections.length,totalGrossMicroUsd:String(gross),totalEarnedReversalMicroUsd:String(earned),totalDeferredReversalMicroUsd:String(deferred),corrections,postingAuthorized:false,bankCashMovementVerified:false};
}
// Single-statement owner-scoped read of balances and reversal fence. Use only with
// reversal schema installed; missing schema/errors fail closed, never fall back.
export async function readOwnReversalAwareCredits(db,{owner,now}={}){
 if(typeof owner!=='string'||!/^\d{6,128}$/.test(owner)||!time(now))throw Error('invalid account scope');
 const rows=await db.prepare(`WITH cutoff(user_id,as_of_ms) AS (VALUES(?,?)),
 active AS (
  SELECT t.*,c.as_of_ms,t.grant_units+COALESCE((SELECT SUM(g.units) FROM company_topup_grant_fixture g WHERE g.term_id=t.term_id AND g.user_id=t.user_id AND g.paid_ms<=c.as_of_ms),0) AS effective_grant
  FROM company_credit_terms t JOIN cutoff c ON t.user_id=c.user_id
  WHERE t.starts_ms<=c.as_of_ms AND t.ends_ms>c.as_of_ms
 ), balances AS (
  SELECT t.user_id,t.sku,t.starts_ms,t.ends_ms,t.effective_grant AS grant_units,
   CASE WHEN EXISTS(SELECT 1 FROM company_official_reversal_fixture r WHERE r.order_id=t.order_id AND r.user_id=t.user_id) THEN 1 ELSE 0 END AS frozen,
   COALESCE(SUM(CASE WHEN r.job_id IS NULL THEN h.max_units ELSE 0 END),0) AS held_units,
   COALESCE(SUM(r.debit_microcredits),0) AS spent_units
  FROM active t LEFT JOIN company_credit_holds h ON h.term_id=t.term_id AND h.user_id=t.user_id AND h.held_ms<=t.as_of_ms
   LEFT JOIN company_expense_receipts r ON r.job_id=h.job_id AND r.incurred_ms<=t.as_of_ms
  GROUP BY t.term_id
 ) SELECT *,grant_units-held_units-spent_units AS remaining_units FROM balances ORDER BY starts_ms DESC LIMIT 2`).bind(owner,now).all();
 if(!Array.isArray(rows?.results)||rows.results.length>1)throw Error('invalid balance result');
 const b=rows.results[0];if(!b)return null;
 if(b.user_id!==owner||!['basic','pro'].includes(b.sku)||![0,1].includes(b.frozen)||
 ![b.starts_ms,b.ends_ms,b.grant_units,b.held_units,b.spent_units,b.remaining_units].every(x=>Number.isSafeInteger(x)&&x>=0)||
 b.starts_ms>now||b.ends_ms<=now||b.ends_ms-b.starts_ms!==2592000000||
 b.grant_units<(b.sku==='basic'?500000:2000000)||b.grant_units>(b.sku==='basic'?500000:2000000)+10000000||
 b.held_units+b.spent_units+b.remaining_units!==b.grant_units)throw Error('invalid balance');
 return {plan:b.sku,startsAtMs:b.starts_ms,endsAtMs:b.ends_ms,status:b.frozen?'reversal_review':'active',credits:{scale:1000,granted:b.grant_units,held:b.held_units,used:b.spent_units,available:b.frozen?0:b.remaining_units,frozen:b.frozen?b.remaining_units:0},commercialEntitlement:false};
}
