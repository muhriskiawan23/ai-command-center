import {BOR_OFFICIAL_CATALOG_VERSION,BOR_OFFICIAL_EFFECTIVE_AT_MS,BOR_OFFICIAL_LIST_FX,officialPlan} from './official-plan-catalog.js';
import {parseUsdMicro} from './credit-metering.js';
// Offline synthetic-only primitives for issue #713. Never trust browser input as merchant verification. No live routes, DB writes, entitlements, pricing activation or accounting posting.
function uint(v,label,positive=false){if(typeof v!=="string"||!/^(0|[1-9]\d{0,17})$/.test(v)||(positive&&v==="0"))throw new TypeError(label);return BigInt(v)}

function id(v,label){if(typeof v!=="string"||!/^[A-Za-z0-9:_-]{1,128}$/.test(v))throw new TypeError(label);return v}

function stamp(v){if(!Number.isSafeInteger(v)||v<0||v>8640000000000000)throw new TypeError("timestamp");return v}

export function snapshotPlan(p){if(!["basic","pro"].includes(p.sku))throw new TypeError("sku");const price=uint(p.priceMicroUsd,"price",true),budget=uint(p.maxProviderMicroUsd,"budget",true),credits=uint(p.credits,"credits",true),unit=uint(p.maxCostMicroUsdPerCredit,"credit ceiling",true);if(budget!==credits*unit||budget>=price)throw new RangeError("invalid cost ceiling");return Object.freeze({sku:p.sku,version:id(p.version,"version"),effectiveAtMs:stamp(p.effectiveAtMs),priceMicroUsd:String(price),maxProviderMicroUsd:String(budget),credits:String(credits),maxCostMicroUsdPerCredit:String(unit)})}

export function officialPlanSnapshot(sku){const p=officialPlan(sku);return snapshotPlan({sku,version:BOR_OFFICIAL_CATALOG_VERSION,effectiveAtMs:BOR_OFFICIAL_EFFECTIVE_AT_MS,priceMicroUsd:String(parseUsdMicro(p.priceUsd)),maxProviderMicroUsd:String(parseUsdMicro(p.providerBudgetUsd)),credits:String(p.credits),maxCostMicroUsdPerCredit:'1000'})}

// New orders only; no caller-provided price, credit, FX or version override.
export function quoteOfficialSubscription({sku,orderId,userId,issuedAtMs,expiresAtMs}){return quoteSubscription({plan:officialPlanSnapshot(sku),orderId,userId,issuedAtMs,expiresAtMs,fxMicroIdrPerUsd:String(BigInt(BOR_OFFICIAL_LIST_FX)*1000000n),fxSource:'catalog-20261209'})}

export function quoteSubscription({plan,orderId,userId,issuedAtMs,expiresAtMs,fxMicroIdrPerUsd,fxSource}){const p=snapshotPlan(plan),start=stamp(issuedAtMs),end=stamp(expiresAtMs),fx=uint(fxMicroIdrPerUsd,"fx",true);if(start<p.effectiveAtMs||end<=start||end-start>900000)throw new RangeError("quote window");if(p.version===BOR_OFFICIAL_CATALOG_VERSION&&(JSON.stringify(p)!==JSON.stringify(officialPlanSnapshot(p.sku))||fx!==BigInt(BOR_OFFICIAL_LIST_FX)*1000000n||fxSource!=='catalog-20261209'))throw new Error('official catalog mismatch');return Object.freeze({plan:p,orderId:id(orderId,"order"),userId:id(userId,"user"),issuedAtMs:start,expiresAtMs:end,fxMicroIdrPerUsd:String(fx),fxSource:id(fxSource,"FX source"),amountIdr:String((BigInt(p.priceMicroUsd)*fx+999999999999n)/1000000000000n)})}

function receiptForProjection({quote,payment,term}){const q=quoteSubscription({...quote,plan:quote.plan});if(q.amountIdr!==quote.amountIdr)throw new Error("quote amount mismatch");if(payment.source!=="synthetic_merchant_fixture"||payment.status!=="settled"||payment.currency!=="IDR"||payment.orderId!==q.orderId||payment.amountIdr!==q.amountIdr)throw new Error("unmatched synthetic payment");const paidAtMs=stamp(payment.paidAtMs),start=stamp(term.startMs),end=stamp(term.endMs);if(paidAtMs<q.issuedAtMs||paidAtMs>=q.expiresAtMs||start<paidAtMs||end<=start||end-start>32*86400000||(q.plan.version===BOR_OFFICIAL_CATALOG_VERSION&&end-start!==30*86400000))throw new RangeError("payment or service window");return Object.freeze({orderId:q.orderId,userId:q.userId,planVersion:q.plan.version,sku:q.plan.sku,reference:id(payment.reference,"merchant reference"),paidAtMs,startMs:start,endMs:end,grossMicroUsd:q.plan.priceMicroUsd,amountIdr:q.amountIdr,providerBudgetMicroUsd:q.plan.maxProviderMicroUsd})}

export function projectSubscriptionFinance({records,asOfMs}){stamp(asOfMs);if(!Array.isArray(records))throw new TypeError("records");const orders=new Map(),refs=new Map();let collected=0n,earned=0n,budget=0n,idr=0n;const journals=[];for(const input of records){const r=receiptForProjection(input),old=orders.get(r.orderId);if(old){if(JSON.stringify(old)!==JSON.stringify(r))throw new Error("conflicting order replay");continue}if(refs.has(r.reference))throw new Error("merchant reference reused");orders.set(r.orderId,r);refs.set(r.reference,r.orderId);if(r.paidAtMs>asOfMs)continue;const gross=BigInt(r.grossMicroUsd),elapsed=BigInt(Math.max(0,Math.min(asOfMs,r.endMs)-r.startMs)),duration=BigInt(r.endMs-r.startMs),recognized=gross*elapsed/duration;collected+=gross;earned+=recognized;budget+=BigInt(r.providerBudgetMicroUsd);idr+=BigInt(r.amountIdr);journals.push({source:r.orderId+":receipt",debit:"payment_clearing",credit:"deferred_subscription_revenue",microUsd:String(gross)});if(recognized>0n)journals.push({source:r.orderId+":recognition_as_of:"+asOfMs,debit:"deferred_subscription_revenue",credit:"subscription_revenue",microUsd:String(recognized)})}return {mode:"synthetic_projection_only",asOfMs,uniqueOrders:orders.size,collectedQuoteMicroUsd:String(collected),collectedIdr:String(idr),earnedMicroUsd:String(earned),deferredMicroUsd:String(collected-earned),originalProviderBudgetMicroUsd:String(budget),journals,limitations:["not a persisted journal","not bank cash or actual accounting FX","excludes fees, taxes, refunds, settlements and provider expenses","recognition is cumulative snapshot, never post multiple snapshots"]}}

// Customer-facing synthetic transaction history. The server supplies the verified
// account ID and trusted records; never expose raw receipts, FX internals, or costs.
export function projectOwnSubscriptionTransactions({records,userId,asOfMs}){
 id(userId,"verified account");stamp(asOfMs);
 if(!Array.isArray(records)||records.length>10000)throw new TypeError("bounded records required");
 const own=records.filter(x=>x?.quote?.userId===userId);
 // Reuse full validation and duplicate/conflict detection for the selected account.
 projectSubscriptionFinance({records:own,asOfMs});
 const result=new Map();
 for(const input of own){
  const r=receiptForProjection(input);
  if(r.userId!==userId||r.paidAtMs>asOfMs)continue;
  result.set(r.orderId,{orderId:r.orderId,plan:r.sku,paidAtMs:r.paidAtMs,amountIdr:r.amountIdr,status:"settled",currency:"IDR"});
 }
 return [...result.values()].sort((a,b)=>b.paidAtMs-a.paidAtMs||(a.orderId<b.orderId?-1:a.orderId>b.orderId?1:0)).slice(0,50);
}
