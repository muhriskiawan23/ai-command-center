// Read-only adapter for the existing account boundary; isolated QA only.
// Do not expose this as an active customer entitlement or use production DB.
import {handleOwnCompanyAccount} from './company-customer-account-offline.js';
const owner=x=>typeof x==='string'&&/^\d{6,64}$/.test(x);
const natural=x=>Number.isSafeInteger(x)&&x>=0;
function scope(userId,now){if(!owner(userId)||!natural(now))throw Error('invalid account or clock');}
const freeze=`(EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=c.owner_id)
 OR EXISTS(SELECT 1 FROM dana_review_invoice i JOIN dana_review_unpaid_closure x ON x.invoice_id=i.invoice_id JOIN dana_production_review_claim k ON k.invoice_id=i.invoice_id WHERE i.owner_id=c.owner_id)
 OR EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=c.owner_id AND g.ends_ms>c.now_ms))`;
export async function readOwnDanaReviewCredits(db,userId,now){
 scope(userId,now);
 const response=await db.prepare(`WITH cutoff(owner_id,now_ms) AS (VALUES(?,?))
 SELECT g.owner_id,r.sku,g.starts_ms,g.ends_ms,g.grant_units,
 b.spent_units,b.held_units,
 ${freeze} AS frozen
 FROM cutoff c JOIN dana_review_grant g ON g.owner_id=c.owner_id JOIN dana_ledger_receipt r ON r.invoice_id=g.invoice_id AND r.owner_id=g.owner_id JOIN dana_review_meter_balance b ON b.invoice_id=g.invoice_id AND b.owner_id=g.owner_id
 WHERE g.starts_ms<=c.now_ms AND g.ends_ms>c.now_ms AND g.settled_ms<=c.now_ms
 ORDER BY g.starts_ms DESC LIMIT 2`).bind(userId,now).all();
 const rows=response?.results;
 if(!Array.isArray(rows)||rows.length>1)throw Error('invalid active terms');
 const t=rows[0];if(!t)return null;
 if(t.owner_id!==userId||!['basic','pro'].includes(t.sku)||![t.starts_ms,t.ends_ms,t.grant_units,t.spent_units,t.held_units].every(natural)||t.starts_ms>now||t.ends_ms<=now||t.ends_ms-t.starts_ms!==2592000000||t.grant_units!==(t.sku==='basic'?500000:2000000)||t.spent_units+t.held_units>t.grant_units||![0,1].includes(t.frozen))throw Error('invalid active term');
 return Object.freeze({plan:t.sku,startsAtMs:t.starts_ms,endsAtMs:t.ends_ms,credits:Object.freeze({scale:1000,granted:t.grant_units,used:t.spent_units,held:t.held_units,available:t.frozen?0:t.grant_units-t.spent_units-t.held_units}),reviewHold:t.frozen===1,commercialEntitlement:false,usageAuthorized:false});
}
export async function readOwnDanaReviewTransactions(db,userId,now){
 scope(userId,now);
 const response=await db.prepare(`SELECT r.owner_id,r.invoice_id,r.sku,r.amount_idr,r.settled_ms,g.starts_ms,g.ends_ms,
 CASE WHEN v.invoice_id IS NOT NULL THEN v.kind WHEN h.invoice_id IS NOT NULL THEN 'review_hold' ELSE 'review_settled' END AS status
 FROM dana_ledger_receipt r JOIN dana_review_grant g ON g.invoice_id=r.invoice_id AND g.owner_id=r.owner_id
 LEFT JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id
 LEFT JOIN dana_review_hold h ON h.invoice_id=r.invoice_id
 WHERE r.owner_id=? AND r.settled_ms<=? ORDER BY r.settled_ms DESC,r.invoice_id LIMIT 100`).bind(userId,now).all();
 if(!Array.isArray(response?.results)||response.results.length>100)throw Error('invalid transaction result');
 return response.results.map(r=>{
  if(r.owner_id!==userId||typeof r.invoice_id!=='string'||!['basic','pro'].includes(r.sku)||r.amount_idr!==(r.sku==='basic'?73381:183727)||![r.settled_ms,r.starts_ms,r.ends_ms].every(natural)||r.settled_ms>now||r.starts_ms<r.settled_ms||r.ends_ms-r.starts_ms!==2592000000||!['refund','chargeback','review_hold','review_settled'].includes(r.status))throw Error('invalid receipt');
  return Object.freeze({invoiceId:r.invoice_id,plan:r.sku,currency:'IDR',amountIdr:r.amount_idr,settledAtMs:r.settled_ms,startsAtMs:r.starts_ms,endsAtMs:r.ends_ms,status:r.status,commercialEntitlement:false});
 });
}
// Reuse existing session recheck, origin check, rate limit and DB separation.
// No public routing, no alternate authentication, no client-controlled user ID.
export async function handleOwnDanaReviewAccount(request,env,deps={}){
 if(env?.BOR_DANA_REVIEW_ACCOUNT_ENABLED!=='true')return new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}});
 return handleOwnCompanyAccount(request,env,{getSession:deps.getSession,openIsolatedDb:deps.openIsolatedDb,limitAccount:deps.limitAccount,clock:deps.clock,readCredits:readOwnDanaReviewCredits,readTransactions:readOwnDanaReviewTransactions});
}
