import {dokuPlan} from './doku-plan-catalog.js';
export const STORAGE_BYTES=Object.freeze({guest:0,free:100_000_000,basic:2_000_000_000,pro:5_000_000_000});
// Only authenticated server account and verified persisted subscription may be supplied.
export function libraryEntitlement({authenticated,subscription,nowMs}){
 if(!Number.isSafeInteger(nowMs)||nowMs<0) throw new TypeError('invalid time');
 if(authenticated!==true) return {plan:'guest',library:false,quotaBytes:0};
 const active=subscription?.status==='active'&&['basic','pro'].includes(subscription.sku)&&Number.isSafeInteger(subscription.startsAtMs)&&Number.isSafeInteger(subscription.expiresAtMs)&&subscription.startsAtMs<=nowMs&&nowMs<subscription.expiresAtMs;
 const plan=active?subscription.sku:'free';
 return {plan,library:true,quotaBytes:STORAGE_BYTES[plan]};
}
export function canReserveUpload(entitlement,usedBytes,incomingBytes){
 return entitlement?.library===true&&Number.isSafeInteger(entitlement.quotaBytes)&&Number.isSafeInteger(usedBytes)&&usedBytes>=0&&Number.isSafeInteger(incomingBytes)&&incomingBytes>0&&usedBytes<=entitlement.quotaBytes&&incomingBytes<=entitlement.quotaBytes-usedBytes;
}
// Pure policy only: concurrent uploads require atomic reservation in persistent storage.
// Verified sandbox grants must not be passed to real account entitlement writers.
export function sandboxGrantTerms(sku){
 const plan=dokuPlan(sku);
 return {credits:plan.credits,periodDays:plan.periodDays,quotaBytes:STORAGE_BYTES[sku]};
}
