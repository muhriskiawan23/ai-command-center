// Trusted server orchestration candidate only. Not reachable from any Worker route.
import {buildDanaOrder} from './dana-payment-contracts.js';
const result=name=>Object.freeze({result:name,authorization:'not_granted'});
export function createDanaCheckoutCoordinator({journal,transport,clock=Date.now}){
 if(!journal||!transport||typeof clock!=='function'||typeof transport.execute!=='function')throw new TypeError('Sandbox coordinator configuration');
 return Object.freeze({async create({invoiceId,ownerId,order,externalId,channelId}){
  let o,s,admitted;
  try{
   o=structuredClone(order);
   s=Object.freeze({attemptId:o.orderId,invoiceId,ownerId});
   admitted=await journal.admit({invoiceId,ownerId,order:o,externalId,channelId,nowMs:clock()});
  }catch{return result('admission_unverified');}
  if(admitted.result!=='attempt_recorded')return result('admission_blocked');
  if(admitted.state==='reference_bound')return result('reference_bound');
  if(admitted.state!=='prepared')return result('reconciliation_required');
  let claim;
  try{claim=await journal.claimDispatch({...s,nowMs:clock()});}
  catch{return result('reconciliation_required');}
  if(claim.result!=='dispatch_claimed')return result('dispatch_not_claimed');
  // Once claimed, ambiguity must never be treated as permission to resend.
  const hold=async()=>{
   try{await journal.markUncertain({...s,nowMs:clock()});}catch{}
   return result('reconciliation_required');
  };
  try{
   const nowMs=clock();
   const snapshot=structuredClone(claim.order);
   const expected=buildDanaOrder(snapshot,nowMs);
   if(snapshot.orderId!==s.attemptId||expected.rawBody!==claim.requestBody||
      expected.path!==claim.requestPath||claim.externalId!==externalId||claim.channelId!==channelId)return await hold();
   // No caller-selected URLs or headers. Transport reconstructs the signed body
   // from the exact durable snapshot, not from the mutable browser request.
   const candidate=await transport.execute({order:snapshot,operation:'create',externalId:claim.externalId,channelId:claim.channelId,nowMs});
   if(candidate?.result!=='order_reference_candidate')return await hold();
   const bound=await journal.recordCreateCandidate({...s,candidate,nowMs:clock()});
   if(bound.result!=='reference_bound')return await hold();
   return result('reference_bound');
  }catch{return await hold();}
 }});
}
