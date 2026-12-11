// Synthetic QA only: no network transport, provider ACK or commercial entitlement.
import {prepareHostedPilotRequest} from './dana-hosted-pilot-request.js';
const enc=new TextEncoder();
const id=(v,n)=>typeof v==='string'&&v.length>=1&&v.length<=n&&/^[A-Za-z0-9._-]+$/.test(v);
const result=state=>Object.freeze({result:state,authorization:'not_granted',networkEnabled:false,commercialEntitlement:false});
export function createHostedPilotDispatchReview({db,config,key,simulateCreateOrder,clock=Date.now}={}){
 if(config?.mode!=='isolated-review'||typeof db?.prepare!=='function'||typeof simulateCreateOrder!=='function')throw Error('Isolated simulation required');
 return Object.freeze({async dispatch({attemptId,ownerId,approvalId,externalId}={}){
  if(![attemptId,ownerId,approvalId].every(v=>id(v,64))||!id(externalId,36))return result('review_required');
  try{
   const row=await db.prepare('SELECT * FROM dana_pilot_reservation WHERE attempt_id=? AND merchant_id=? AND owner_id=? AND approval_id=?').bind(attemptId,config.merchantId,ownerId,approvalId).first();
   if(!row)return result('review_required');
   const r={attemptId:row.attempt_id,merchantId:row.merchant_id,ownerId:row.owner_id,approvalId:row.approval_id,amountIdr:row.amount_idr,reservedMs:row.reserved_ms,mode:row.mode,purpose:row.purpose};
   const now=clock(),request=await prepareHostedPilotRequest({reservation:r,config,key,externalId,nowMs:now});
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(request.body))),v=>v.toString(16).padStart(2,'0')).join('');
   const w=await db.prepare('INSERT INTO dana_pilot_dispatch VALUES(?,?,?,?)').bind(attemptId,externalId,digest,now).run();
   if(w?.success!==true||w.meta?.changes!==1)return result('review_required');
   const claim=await db.prepare('SELECT * FROM dana_pilot_dispatch WHERE attempt_id=?').bind(attemptId).first();
   if(claim?.external_id!==externalId||claim.request_sha256!==digest||claim.dispatched_ms!==now)return result('review_required');
   let reference=null;
   try{
    // Do not pass signed request or merchant identifiers to simulation. No real transport.
    const p=await simulateCreateOrder({attemptId,amountIdr:r.amountIdr});
    if(p?.responseCode==='2005400'&&p.partnerReferenceNo===attemptId&&id(p.referenceNo,64)&&typeof p.webRedirectUrl==='string'&&p.webRedirectUrl.length<=2048){
     const u=new URL(p.webRedirectUrl);
     if(u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&u.hostname==='checkout.example.test'&&!u.port)reference=p.referenceNo;
    }
   }catch{/* A failed simulation is uncertain; never reopen the dispatch fence. */}
   const state=reference?'reference_observed':'uncertain';
   const obs=await db.prepare('INSERT INTO dana_pilot_dispatch_observation VALUES(?,?,?,?)').bind(attemptId,state,reference,clock()).run();
   if(obs?.success!==true||obs.meta?.changes!==1)return result('review_required');
   const saved=await db.prepare('SELECT outcome,provider_reference FROM dana_pilot_dispatch_observation WHERE attempt_id=?').bind(attemptId).first();
   return saved?.outcome===state&&saved.provider_reference===reference?result(state):result('review_required');
  }catch{return result('review_required');}
 }});
}
