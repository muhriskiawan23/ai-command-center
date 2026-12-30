import {DOKU_PLAN_CATALOG,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
import {STORAGE_BYTES,libraryEntitlement} from './doku-entitlement-core.js';

// Read-only projection. Caller must resolve authenticated account and owner-scoped
// subscription from trusted persistence. Never pass browser or sandbox grants.
export function publicPlanCatalog(){
 return {version:DOKU_CATALOG_VERSION,checkoutEnabled:false,plans:[
 {sku:'free',priceUsd:'0',amountIdr:0,credits:null,periodDays:null,quotaBytes:STORAGE_BYTES.free},
 ...Object.entries(DOKU_PLAN_CATALOG).map(([sku,p])=>({sku,priceUsd:p.priceUsd,amountIdr:p.amountIdr,credits:p.credits,periodDays:p.periodDays,quotaBytes:STORAGE_BYTES[sku]}))
 ]};
}
export function accountPlanView({accountId,subscription,nowMs}){
 const authenticated=typeof accountId==='string'&&accountId.length>0;
 if(subscription&&(!authenticated||subscription.accountId!==accountId))throw new Error('subscription owner mismatch');
 const e=libraryEntitlement({authenticated,subscription,nowMs});
 const paid=e.plan==='basic'||e.plan==='pro';
 const remaining=paid?subscription.creditsRemaining:null;
 if(remaining!=null&&(!Number.isSafeInteger(remaining)||remaining<0||remaining>DOKU_PLAN_CATALOG[e.plan].credits))throw new Error('invalid credit balance');
 const total=paid?subscription.creditsTotal:null;
 const used=paid?subscription.creditsUsed:null;
 const reserved=paid?subscription.creditsReserved:null;
 if([total,used,reserved].some(v=>v!=null)){
  if(![total,used,reserved,remaining].every(v=>Number.isSafeInteger(v)&&v>=0)||total!==DOKU_PLAN_CATALOG[e.plan].credits||used+reserved+remaining!==total)throw Error('inconsistent credit breakdown');
 }
 const scheduledPlan=paid?subscription.scheduledPlan??null:null;
 const scheduledAtMs=paid?subscription.scheduledAtMs??null:null;
 const scheduledKind=paid?subscription.scheduledKind??null:null;
 if(scheduledPlan!==null&&!['free','basic','pro'].includes(scheduledPlan))throw Error('invalid scheduled plan');
 if(scheduledAtMs!==null&&(!Number.isSafeInteger(scheduledAtMs)||scheduledAtMs<nowMs))throw Error('invalid scheduled date');
 if(scheduledKind!==null&&!['renewal','downgrade','cancel'].includes(scheduledKind))throw Error('invalid scheduled change');
 return {authenticated,plan:e.plan,library:e.library,quotaBytes:e.quotaBytes,
  expiresAtMs:paid?subscription.expiresAtMs:null,
  creditsRemaining:remaining??null,creditsTotal:total??null,creditsUsed:used??null,creditsReserved:reserved??null,
  scheduledPlan,scheduledAtMs,scheduledKind,cancellationScheduled:scheduledKind==='cancel',
  checkoutEnabled:false,catalogVersion:DOKU_CATALOG_VERSION};
}
