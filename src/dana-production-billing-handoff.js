// Offline handoff to existing official billing catalog; no settlement or network.
import {commercialCreditProduct,BOR_OFFICIAL_EFFECTIVE_AT_MS} from './official-plan-catalog.js';
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted',commercialEntitlement:false});
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253399708799999;
// All three arguments must be server-owned evidence. This is screening, not authentication.
export function screenDanaProductionBillingHandoff({notice,invoice,query,nowMs,allowCommercialTopup=false}={}){
 try{
  if(notice?.authenticated!==true||notice.authorization!=='not_granted'||notice.status!=='00'||notice.currency!=='IDR'||notice.requiresAuthoritativeQuery!==true)return hold();
  if(invoice?.environment!=='production'||invoice.provider!=='dana'||!['hosted','qris'].includes(invoice.mode)||invoice.state!=='pending'||invoice.refundHold!==false||
    (invoice.sku==='topup'&&allowCommercialTopup!==true))return hold();
  if(![invoice.invoiceId,invoice.ownerId,invoice.attemptId,invoice.merchantId,invoice.clientId,invoice.providerReference].every(id))return hold();
  const plan=commercialCreditProduct(invoice.sku),amount=Number(plan.priceIdr);
  if(invoice.catalogVersion!==plan.version||invoice.amountIdr!==amount||invoice.priceMicroUsd!==Math.round(Number(plan.priceUsd)*1000000)||invoice.grantUnits!==plan.credits*1000)return hold();
  if(notice.orderId!==invoice.attemptId||notice.merchantId!==invoice.merchantId||notice.providerReference!==invoice.providerReference||notice.amount!==String(amount)+'.00')return hold();
  if(query?.environment!=='production'||query.status!=='paid_candidate'||query.authorization!=='not_granted'||query.requiresAtomicSettlement!==true||query.orderId!==invoice.attemptId||query.providerReference!==invoice.providerReference||query.merchantId!==invoice.merchantId||query.clientId!==invoice.clientId||query.mode!==invoice.mode||query.amountIdr!==amount||query.currency!=='IDR')return hold();
  if(![invoice.issuedMs,invoice.expiresMs,query.paidAtMs,query.completedMs,nowMs].every(time)||invoice.issuedMs<BOR_OFFICIAL_EFFECTIVE_AT_MS||invoice.expiresMs<=invoice.issuedMs||invoice.expiresMs-invoice.issuedMs>900000||query.paidAtMs<invoice.issuedMs||query.paidAtMs>=invoice.expiresMs||query.completedMs<query.paidAtMs||nowMs<query.completedMs)return hold();
  return Object.freeze({result:'billing_review_candidate',authorization:'not_granted',commercialEntitlement:false,requiresAtomicSettlement:true,invoiceId:invoice.invoiceId,ownerId:invoice.ownerId,attemptId:invoice.attemptId,merchantId:invoice.merchantId,clientId:invoice.clientId,providerReference:invoice.providerReference,mode:invoice.mode,sku:invoice.sku,catalogVersion:invoice.catalogVersion,amountIdr:amount,paidAtMs:query.paidAtMs,issuedMs:invoice.issuedMs,expiresMs:invoice.expiresMs});
 }catch{return hold();}
}
