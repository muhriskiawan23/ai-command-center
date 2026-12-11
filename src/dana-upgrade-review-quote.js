// Phase 2 isolated preview only. All inputs must come from a trusted ledger snapshot.
// Not an invoice, reservation, payment request, or entitlement change.
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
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
