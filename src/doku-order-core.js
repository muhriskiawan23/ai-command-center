import {DOKU_CATALOG_VERSION,dokuPlan} from './doku-plan-catalog.js';
// Offline domain helpers only. Caller must authenticate account and independently verify provider evidence.
export function createDokuOrderSnapshot({accountId,invoiceId,sku,nowMs}) {
 if(typeof accountId!=='string'||!accountId.trim()) throw new TypeError('invalid account');
 if(typeof invoiceId!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(invoiceId)) throw new TypeError('invalid invoice');
 if(!Number.isSafeInteger(nowMs)||nowMs<0) throw new TypeError('invalid time');
 const plan=dokuPlan(sku);
 return Object.freeze({accountId,invoiceId,sku,catalogVersion:DOKU_CATALOG_VERSION,amountIdr:plan.amountIdr,currency:'IDR',credits:plan.credits,periodDays:plan.periodDays,createdAtMs:nowMs,status:'pending'});
}
// Whole rupiah only: a positive safe integer or its plain decimal string (optionally .0 / .00).
export function parseIdrAmount(value){
 if(typeof value==='string'&&/^[1-9]\d{0,14}(\.0{1,2})?$/.test(value))value=Number(value);
 return Number.isSafeInteger(value)&&value>0?value:null;
}
// Normalized evidence, not raw DOKU payload. This does not authenticate evidence or grant entitlements.
export function matchesDokuPayment(order,evidence) {
 return Boolean(order&&evidence&&order.status==='pending'&&evidence.invoiceId===order.invoiceId&&Number.isSafeInteger(evidence.amountIdr)&&evidence.amountIdr===order.amountIdr&&evidence.currency===order.currency&&evidence.status==='paid');
}
