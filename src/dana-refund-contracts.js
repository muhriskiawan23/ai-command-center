// Offline non-aggregator, full-refund contract. No signing, fetch, grants or posting.
// Only trusted persisted paid-order facts may be supplied by a future coordinator.
const paths=Object.freeze({hosted:'/payment-gateway/v1.0/debit/refund.htm',qris:'/v1.0/debit/refund.htm'});
const id=(x,n=64)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
const check=x=>{if(!x)throw new Error('Invalid sandbox refund contract');};
const held=()=>Object.freeze({result:'review_required',authorization:'not_granted',refundExecuted:false});
function scope(o,r){
 check(o&&r&&o.provider==='dana'&&o.environment==='sandbox'&&Object.hasOwn(paths,o.mode)&&o.state==='matched_paid_candidate');
 check(id(o.merchantId)&&id(o.clientId,36)&&id(o.orderId,o.mode==='qris'?25:64)&&id(o.providerReference)&&id(o.originalExternalId,36));
 check(o.currency==='IDR'&&Number.isSafeInteger(o.amountIdr)&&o.amountIdr>0&&time(o.paidAtMs));
 check(r.amountIdr===o.amountIdr&&id(r.partnerRefundNo)&&r.partnerRefundNo!==o.orderId&&r.partnerRefundNo!==o.providerReference&&time(r.requestedAtMs)&&r.requestedAtMs>=o.paidAtMs);
 if(o.mode==='qris'||o.storeId!==undefined)check(id(o.storeId));
 return {path:paths[o.mode],amount:{value:String(o.amountIdr)+'.00',currency:'IDR'}};
}
export function buildDanaRefund(o,r){
 const {path,amount}=scope(o,r);
 const body={merchantId:o.merchantId,originalReferenceNo:o.providerReference,originalPartnerReferenceNo:o.orderId,originalExternalId:o.originalExternalId,partnerRefundNo:r.partnerRefundNo,refundAmount:amount};
 if(o.storeId!==undefined)body.externalStoreId=o.storeId;
 return Object.freeze({path,rawBody:JSON.stringify(body),clientId:o.clientId,authorization:'not_granted',requiresDurableClaim:true});
}
function timestamp(v){
 if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(v))return null;
 const ms=Date.parse(v);
 return time(ms)&&new Date(ms+25200000).toISOString().slice(0,19)===v.slice(0,19)?ms:null;
}
// Response screening is not authenticity or confirmation of cash movement.
// Pending, conflicting or unexpected responses require reconciliation; never auto-retry.
export function screenDanaRefund(o,r,{httpStatus,body:p,observedAtMs}={}){
 try{
  const {amount}=scope(o,r);check(time(observedAtMs)&&observedAtMs>=r.requestedAtMs);
  check(p&&typeof p==='object'&&!Array.isArray(p)&&p.originalPartnerReferenceNo===o.orderId&&p.partnerRefundNo===r.partnerRefundNo&&p.refundAmount?.value===amount.value&&p.refundAmount?.currency==='IDR');
  if(Object.hasOwn(p,'merchantId'))check(p.merchantId===o.merchantId);
  if(Object.hasOwn(p,'originalReferenceNo'))check(p.originalReferenceNo===o.providerReference);
  if(Object.hasOwn(p,'originalExternalId'))check(p.originalExternalId===o.originalExternalId);
  if(Object.hasOwn(p,'externalStoreId'))check(o.storeId!==undefined&&p.externalStoreId===o.storeId);
  // Auth/capture and partial refund flows are outside this initial contract.
  check(!Object.hasOwn(p,'originalCaptureNo'));
  if(httpStatus===202&&p.responseCode==='2025800')return Object.freeze({result:'pending_review',authorization:'not_granted',refundExecuted:false,requiresReconciliation:true});
  check(httpStatus===200&&p.responseCode==='2005800'&&p.originalReferenceNo===o.providerReference&&id(p.refundNo)&&p.refundNo!==o.providerReference&&p.refundNo!==o.orderId);
  const refundedAtMs=timestamp(p.refundTime);check(refundedAtMs!==null&&refundedAtMs>=r.requestedAtMs-999&&refundedAtMs>=o.paidAtMs-999&&refundedAtMs<=observedAtMs);
  return Object.freeze({result:'refund_response_candidate',authorization:'not_granted',refundExecuted:false,requiresAuthenticatedTransport:true,requiresReconciliation:true,orderId:o.orderId,providerReference:o.providerReference,partnerRefundNo:r.partnerRefundNo,providerRefundNo:p.refundNo,amountIdr:o.amountIdr,refundedAtMs,mode:o.mode});
 }catch{return held();}
}
