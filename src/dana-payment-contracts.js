// Offline request construction and response shape screening, not a network adapter.
// Inputs must come from a trusted persisted server order, never browser values.
import {signDanaSnap} from './dana-snap-signature.js';
import {hostedOrderFields} from './dana-hosted-order-policy.js';
const API='https://api.sandbox.dana.id';
const ORIGIN='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const CONTRACTS=Object.freeze({
 hosted:Object.freeze({create:'/payment-gateway/v1.0/debit/payment-host-to-host.htm',query:'/payment-gateway/v1.0/debit/status.htm',service:'54',created:'2005400'}),
 qris:Object.freeze({create:'/v1.0/qr/qr-mpm-generate.htm',query:'/rest/v1.1/debit/status',service:'47',created:'2004700'})
});
function check(ok){if(!ok)throw new Error('Invalid DANA contract input');}
const id=(x,n)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
function iso(ms){check(Number.isSafeInteger(ms)&&ms>=0&&ms<253402275600000);return new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';}
function scope(o){
 check(o&&Object.hasOwn(CONTRACTS,o.mode)&&o.provider==='dana'&&o.environment==='sandbox');
 const c=CONTRACTS[o.mode];
 check(id(o.orderId,o.mode==='qris'?25:64)&&id(o.merchantId,64)&&id(o.clientId,36));
 check(Number.isSafeInteger(o.amountIdr)&&o.amountIdr>0&&o.currency==='IDR');
 if(o.mode==='qris')check(id(o.storeId,64));
 return {c,amount:{value:String(o.amountIdr)+'.00',currency:'IDR'}};
}
export function buildDanaOrder(o,nowMs){
 const {c,amount}=scope(o);check(Number.isSafeInteger(nowMs)&&Number.isSafeInteger(o.expiresAtMs)&&o.expiresAtMs>nowMs&&o.expiresAtMs-nowMs<=86400000);
 const expiry=iso(o.expiresAtMs);
 const body={partnerReferenceNo:o.orderId,merchantId:o.merchantId,amount};
 if(o.mode==='hosted'){
  check(typeof o.mcc==='string'&&/^\d{4}$/.test(o.mcc));
  Object.assign(body,hostedOrderFields(o,nowMs),{validUpTo:expiry,urlParams:[{url:ORIGIN+'/checkout/return',type:'PAY_RETURN',isDeeplink:'N'},{url:ORIGIN+'/v1.0/debit/notify',type:'NOTIFICATION',isDeeplink:'N'}],additionalInfo:{order:{orderTitle:'BOR AI sandbox order',scenario:'REDIRECT'},mcc:o.mcc,envInfo:{sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'}}});
 }else{
  Object.assign(body,{storeId:o.storeId,validityPeriod:expiry,additionalInfo:{terminalSource:'MER',envInfo:{sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'}}});
 }
 return Object.freeze({path:c.create,rawBody:JSON.stringify(body),clientId:o.clientId});
}
export function buildDanaQuery(o){
 const {c,amount}=scope(o);
 const body={originalPartnerReferenceNo:o.orderId,serviceCode:c.service,merchantId:o.merchantId,amount};
 if(o.providerReference!==undefined){check(id(o.providerReference,64));body.originalReferenceNo=o.providerReference;}
 if(o.mode==='qris')body.externalStoreId=o.storeId;
 return Object.freeze({path:c.query,rawBody:JSON.stringify(body),clientId:o.clientId});
}
export async function prepareDanaRequest({order,operation,key,externalId,channelId,nowMs}){
 check(operation==='create'||operation==='query');check(id(externalId,36)&&id(channelId,5));
 const p=operation==='create'?buildDanaOrder(order,nowMs):buildDanaQuery(order);
 const timestamp=iso(nowMs);
 const signature=await signDanaSnap({key,path:p.path,rawBody:p.rawBody,timestamp});
 return Object.freeze({url:API+p.path,method:'POST',redirect:'manual',headers:Object.freeze({'Content-Type':'application/json','X-TIMESTAMP':timestamp,'X-SIGNATURE':signature,'X-PARTNER-ID':p.clientId,'X-EXTERNAL-ID':externalId,'CHANNEL-ID':channelId,'ORIGIN':ORIGIN}),body:p.rawBody});
}
// This is screening, not authenticity: never grants fulfillment, even on exact match.
// A provider reference must already be bound by a durable trusted order workflow.
export function screenDanaQuery(o,p){
 try{
  const {c,amount}=scope(o);check(id(o.providerReference,64));
  check(p&&p.responseCode==='2005500'&&p.originalPartnerReferenceNo===o.orderId&&p.originalReferenceNo===o.providerReference&&p.serviceCode===c.service);
  check(p.transAmount?.value===amount.value&&p.transAmount?.currency==='IDR');
  if(Object.hasOwn(p,'amount'))check(p.amount?.value===amount.value&&p.amount?.currency==='IDR');
  if(Object.hasOwn(p,'merchantId'))check(p.merchantId===o.merchantId);
  check(['00','01','02','05','07'].includes(p.latestTransactionStatus));
  const final=p.latestTransactionStatus==='00';
  const status=final?'paid_candidate':p.latestTransactionStatus==='05'?'cancelled':p.latestTransactionStatus==='07'?'not_found':'pending';
  return Object.freeze({matched:true,status,authorization:'not_granted',requiresAuthenticatedTransport:true,requiresAtomicSettlement:true});
 }catch{return Object.freeze({matched:false,status:'unverified',authorization:'not_granted'});}
}

// Optional metadata may be absent, but explicitly malformed reversal fields
// are ambiguous evidence and must not produce a paid candidate.
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
export function danaQueryHasAmbiguousReversal(p){
 if(!Object.hasOwn(p,'additionalInfo'))return false;
 const info=p.additionalInfo;
 if(!record(info))return true;
 if(Object.hasOwn(info,'amountDetail')){
  const detail=info.amountDetail;
  if(!record(detail))return true;
  for(const name of ['refundAmount','chargebackAmount','voidAmount']){
   if(Object.hasOwn(detail,name)){
    const amount=detail[name];
    if(!record(amount)||amount.currency!=='IDR'||amount.value!=='0.00')return true;
   }
  }
 }
 if(Object.hasOwn(info,'statusDetail')){
  const status=info.statusDetail;
  if(!record(status))return true;
  for(const name of ['frozen','cancelled']){
   if(Object.hasOwn(status,name)&&status[name]!==false)return true;
  }
  if(Object.hasOwn(status,'acquirementStatus')&&status.acquirementStatus!=='SUCCESS')return true;
 }
 return false;
}
