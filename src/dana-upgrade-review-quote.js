// Phase 2 isolated preview only. All inputs must come from a trusted ledger snapshot.
// Not an invoice, reservation, payment request, or entitlement change.
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION,BOR_OFFICIAL_LIST_FX} from './official-plan-catalog.js';
const basic=officialPlan('basic'),pro=officialPlan('pro');
const cents=price=>Number(price.replace('.',''));
const PERIOD=basic.periodDays*86400000, BASIC_UNITS=basic.credits*1000, BASIC_CENTS=cents(basic.priceUsd), PRO_CENTS=cents(pro.priceUsd);
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const halfUp=(n,d)=>(2n*n+d)/(2n*d);
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted'});
export function quoteDanaUpgradeReview({mode,term,nowMs,remainingBasicUnits,hasFuturePaidTerm,hasUnresolvedOrder,hasUsageHolds,refundHold,fxIdrPerUsd}={}){
 if(mode!=='isolated-review'||term?.sku!=='basic'||typeof term.id!=='string'||!term.id||!natural(term.version)||!natural(term.startsMs)||!natural(term.endsMs)||term.endsMs-term.startsMs!==PERIOD||!natural(nowMs)||nowMs<term.startsMs||nowMs>=term.endsMs||!natural(term.paidUsdCents)||term.paidUsdCents<=0||term.paidUsdCents>BASIC_CENTS||!natural(remainingBasicUnits)||remainingBasicUnits>BASIC_UNITS||[hasFuturePaidTerm,hasUnresolvedOrder,hasUsageHolds,refundHold].some(x=>x!==false)||!natural(fxIdrPerUsd)||fxIdrPerUsd<1||fxIdrPerUsd>1000000)return hold();
 const time=BigInt(term.endsMs-nowMs),period=BigInt(PERIOD),units=BigInt(remainingBasicUnits),max=BigInt(BASIC_UNITS);
 const [num,den]=time*max<=units*period?[time,period]:[units,max];
 const residual=BigInt(term.paidUsdCents)*num,charge=BigInt(PRO_CENTS)*den-residual;
 return Object.freeze({result:'upgrade_preview',authorization:'not_granted',commercialEntitlement:false,checkoutEnabled:false,catalogVersion:BOR_OFFICIAL_CATALOG_VERSION,termId:term.id,termVersion:term.version,quotedMs:nowMs,remainingBasicUnits,ratioNumerator:num.toString(),ratioDenominator:den.toString(),residualUsdCentsNumerator:residual.toString(),chargeUsdCentsNumerator:charge.toString(),chargeUsdCentsDenominator:den.toString(),chargeUsdCents:Number(halfUp(charge,den)),fxIdrPerUsd,chargeIdr:Number(halfUp(charge*BigInt(fxIdrPerUsd),den*100n)),requiresSnapshotReservation:true});
}

// Read one coherent, owner-scoped snapshot of the canonical settled term.
// No quote can be accepted until term replacement and payment are atomic.
export async function getDanaCommercialUpgradePreview({db,merchantId,clientId},userId,nowMs,{offer=false}={}){
 const row=await db.prepare(`SELECT t.order_id,t.sku,t.starts_ms,t.ends_ms,t.settled_ms,
  i.price_micro_usd,b.grant_units-b.spent_units-b.held_units AS remaining,b.held_units,
  EXISTS(SELECT 1 FROM bor_commercial_subscription_terms f WHERE f.user_id=t.user_id AND f.starts_ms>?2) AS future_term,
  EXISTS(SELECT 1 FROM dana_review_invoice x WHERE x.owner_id=t.user_id
   AND NOT EXISTS(SELECT 1 FROM dana_review_grant g WHERE g.invoice_id=x.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM dana_review_unpaid_closure z WHERE z.invoice_id=x.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM dana_review_unsent_closure z WHERE z.invoice_id=x.invoice_id)) AS pending_invoice,
  (EXISTS(SELECT 1 FROM dana_review_grant g JOIN dana_review_hold h ON h.invoice_id=g.invoice_id WHERE g.owner_id=t.user_id AND g.ends_ms>?2)
   OR EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=t.user_id)
   OR EXISTS(SELECT 1 FROM dana_review_invoice x JOIN dana_review_unpaid_closure c ON c.invoice_id=x.invoice_id
     JOIN dana_production_review_claim p ON p.invoice_id=x.invoice_id WHERE x.owner_id=t.user_id)) AS held
  FROM bor_commercial_subscription_terms t
  JOIN dana_review_invoice i ON i.invoice_id=t.order_id AND i.owner_id=t.user_id
  JOIN dana_review_meter_balance b ON b.invoice_id=t.order_id AND b.owner_id=t.user_id
  WHERE t.user_id=?1 AND t.starts_ms<=?2 AND t.ends_ms>?2 AND t.sku='basic' AND i.merchant_id=?3 AND i.client_id=?4
  ORDER BY t.starts_ms DESC LIMIT 1`).bind(userId,nowMs,merchantId,clientId).first();
 if(!row)return null;
 const preview=quoteDanaUpgradeReview({
  mode:'isolated-review',term:{id:row.order_id,sku:row.sku,version:row.settled_ms,
   startsMs:row.starts_ms,endsMs:row.ends_ms,paidUsdCents:row.price_micro_usd/10000},
  nowMs,remainingBasicUnits:row.remaining,hasFuturePaidTerm:row.future_term!==0,hasUnresolvedOrder:row.pending_invoice!==0,
  hasUsageHolds:row.held_units!==0,refundHold:row.held!==0,fxIdrPerUsd:Number(BOR_OFFICIAL_LIST_FX)
 });
 if(preview.result!=='upgrade_preview')return Object.freeze({error:'upgrade_requires_review'});
 if(!offer||nowMs+1020000>row.ends_ms)return Object.freeze({error:'upgrade_unavailable',estimateIdr:preview.chargeIdr,currency:'IDR'});
 const quotedMs=Math.floor(nowMs/1000)*1000;
 const offerId=crypto.randomUUID().replaceAll('-',''),expiresAtMs=quotedMs+120000;
 const write=await db.prepare('INSERT INTO dana_commercial_upgrade_offers VALUES(?,?,?,?,?,?,?,?,?,?)').bind(
  offerId,row.order_id,userId,merchantId,clientId,row.remaining,preview.chargeIdr,preview.chargeUsdCents*10000,quotedMs,expiresAtMs
 ).run();
 if(write?.success!==true||write.meta?.changes!==1)throw Error('upgrade quote not reserved');
 return Object.freeze({error:'upgrade_confirmation_required',estimateIdr:preview.chargeIdr,currency:'IDR',upgradeOfferId:offerId,expiresAtMs});
}

export async function readDanaUpgradeOffer({db,merchantId,clientId},userId,offerId,at){
 return db.prepare(`SELECT offer_id,amount_idr,price_micro_usd FROM dana_commercial_upgrade_offers q
  WHERE q.offer_id=? AND q.owner_id=? AND q.merchant_id=? AND q.client_id=? AND q.quoted_ms<=? AND q.expires_ms>?
  AND NOT EXISTS(SELECT 1 FROM dana_commercial_upgrade_orders o WHERE o.offer_id=q.offer_id)`)
  .bind(offerId,userId,merchantId,clientId,at,at).first();
}
