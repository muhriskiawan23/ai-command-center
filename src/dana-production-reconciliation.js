// Internal composition candidate. Dependencies must be trusted server adapters.
// No settlement, entitlement, provider ACK, or automatic retries.
import {screenDanaProductionBillingHandoff} from './dana-production-billing-handoff.js';
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted',commercialEntitlement:false});
export function createDanaProductionReconciliation({findInvoice,claimNotice,queryPayment,retainCandidate,acquireLease,clock=Date.now}={}){
 if(![findInvoice,claimNotice,queryPayment,retainCandidate,acquireLease,clock].every(f=>typeof f==='function'))throw new TypeError('Missing trusted reconciliation adapter');
 return Object.freeze({async reconcile(notice){
  try{
   if(notice?.authenticated!==true||notice.authorization!=='not_granted'||notice.requiresAuthoritativeQuery!==true||notice.status!=='00'||notice.currency!=='IDR')return hold();
   const invoice=await findInvoice({attemptId:notice.orderId,merchantId:notice.merchantId,providerReference:notice.providerReference});
   if(!invoice||invoice.environment!=='production'||invoice.provider!=='dana'||invoice.state!=='pending'||invoice.refundHold!==false||invoice.attemptId!==notice.orderId||invoice.merchantId!==notice.merchantId||invoice.providerReference!==notice.providerReference||notice.amount!==String(invoice.amountIdr)+'.00')return hold();
   // Adapter must atomically claim one attempt, validate the immutable invoice and read back the claim.
   const claim=await claimNotice({invoice,notice});
   if(claim?.result!=='claimed'||claim.attemptId!==invoice.attemptId||claim.providerReference!==invoice.providerReference)return hold();
   const lease=await acquireLease(invoice.invoiceId,clock());if(!lease)return hold();
   const query=await queryPayment({invoice,claim});
   const candidate=screenDanaProductionBillingHandoff({notice,invoice,query,nowMs:clock()});
   if(candidate.result!=='billing_review_candidate')return hold();
   const retained=await retainCandidate(candidate,{token:lease.token,nowMs:clock()});
   if(retained?.result!=='retained'||retained.invoiceId!==candidate.invoiceId||retained.attemptId!==candidate.attemptId||retained.providerReference!==candidate.providerReference)return hold();
   return Object.freeze({result:'review_candidate_retained',authorization:'not_granted',commercialEntitlement:false});
  }catch{return hold();}
 }});
}
