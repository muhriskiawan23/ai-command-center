// Trusted internal sandbox coordinator, not mounted to an HTTP endpoint.
// This records a limited observation, not a receipt authorizing fulfillment.
import {verifyDanaNotify} from './dana-snap-signature.js';
import {buildDanaQuery} from './dana-payment-contracts.js';
import {matchesDanaQueryClaim} from './dana-query-claim-proof.js';
const id=(x,n=64)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const validTime=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
const result=(name)=>Object.freeze({result:name,authorization:'not_granted',sandbox:true});
export function createDanaNotifyReconciler({db,transport,providerKey,merchantId,clientId,channelId,clock=Date.now,newExternalId=()=>crypto.randomUUID()}){
 if(!db||typeof db.prepare!=='function'||!transport||typeof transport.execute!=='function'||!id(merchantId)||!id(clientId,36)||!id(channelId,5)||typeof clock!=='function'||typeof newExternalId!=='function')throw new TypeError('Invalid DANA sandbox reconciler');
 return Object.freeze({async reconcile(request){
  let notice,order,a,nowMs,externalId,day;
  try{
   nowMs=clock();
   if(!validTime(nowMs))return result('unverified');
   notice=await verifyDanaNotify({request,providerKey,partnerId:clientId,merchantId,nowMs});
   if(!notice.authenticated)return result('unverified');
   a=await db.prepare("SELECT a.*, i.amount_idr AS invoice_amount FROM dana_sandbox_attempts a JOIN dana_sandbox_invoices i ON i.id=a.invoice_id WHERE a.id=? AND a.merchant_id=? AND a.client_id=? AND a.provider_reference=? AND a.state='reference_bound'")
     .bind(notice.orderId,merchantId,clientId,notice.providerReference).first();
   if(!a||notice.currency!=='IDR'||notice.amount!==String(a.invoice_amount)+'.00'||!Number.isSafeInteger(a.invoice_amount)||a.invoice_amount<=0)return result('unverified');
   order=Object.freeze({...JSON.parse(a.order_snapshot),providerReference:a.provider_reference});
   if(order.orderId!==a.id||order.merchantId!==merchantId||order.clientId!==clientId||order.mode!==a.mode||order.amountIdr!==a.invoice_amount||order.expiresAtMs!==a.expires_at)return result('unverified');
   buildDanaQuery(order);
   // Fresh server-generated message ID; never trust callback headers for uniqueness.
   nowMs=clock();externalId=newExternalId();
   if(!validTime(nowMs)||nowMs<a.updated_at||!id(externalId,36))return result('unverified');
   day=new Date(nowMs+25200000).toISOString().slice(0,10);
  }catch{return result('unverified');}
  try{
   const claim=await db.prepare("INSERT INTO dana_sandbox_notify_queries(attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(attempt_id) DO NOTHING")
     .bind(a.id,merchantId,clientId,day,externalId,notice.status,a.provider_reference,a.invoice_amount,nowMs).run();
   if(claim?.success!==true)return result('claim_unverified');
   if(claim?.meta?.changes!==1)return result('already_claimed_review_required');
   const savedClaim=await db.prepare("SELECT attempt_id,merchant_id,client_id,external_day,external_id,notice_status,provider_reference,amount_idr,claimed_at,state,completed_at,paid_at_ms FROM dana_sandbox_notify_queries WHERE attempt_id=? AND merchant_id=? AND client_id=? AND external_id=?")
     .bind(a.id,merchantId,clientId,externalId).first();
   if(!matchesDanaQueryClaim(savedClaim,{attempt_id:a.id,merchant_id:merchantId,client_id:clientId,external_day:day,external_id:externalId,notice_status:notice.status,provider_reference:a.provider_reference,amount_idr:a.invoice_amount,claimed_at:nowMs}))return result('claim_unverified');
  }catch{return result('claim_unverified');}
  // One automatic query per attempt in this conservative proof. Later or
  // contradictory callbacks must be reviewed, not silently accepted or reissued.
  let state='review',paidAtMs=null;
  try{
   const q=await transport.execute({order,operation:'query',externalId,channelId,nowMs});
   if(q?.result==='query_candidate'&&q.authorization==='not_granted'&&q.requiresAtomicSettlement===true&&q.orderId===a.id&&q.providerReference===a.provider_reference&&q.mode===a.mode){
    if(notice.status==='00'&&q.status==='paid_candidate'&&validTime(q.paidAtMs)&&q.paidAtMs>=a.created_at&&q.paidAtMs<a.expires_at&&q.paidAtMs<=nowMs){state='matched_paid_candidate';paidAtMs=q.paidAtMs;}
    if(notice.status==='05'&&q.status==='cancelled')state='matched_cancelled';
   }
  }catch{}
  try{
   const completedAt=clock();
   if(!validTime(completedAt)||completedAt<nowMs)return result('review_required');
   const write=await db.prepare("UPDATE dana_sandbox_notify_queries SET state=?,completed_at=?,paid_at_ms=? WHERE attempt_id=? AND merchant_id=? AND client_id=? AND external_id=? AND state='claimed'")
     .bind(state,completedAt,paidAtMs,a.id,merchantId,clientId,externalId).run();
   if(write?.success!==true||write.meta?.changes!==1)return result('review_required');
   // Never report a matched observation from write metadata alone. Read back
   // the exact immutable claim, scope and result before returning a candidate.
   const saved=await db.prepare("SELECT state,notice_status,provider_reference,amount_idr,claimed_at,completed_at,paid_at_ms FROM dana_sandbox_notify_queries WHERE attempt_id=? AND merchant_id=? AND client_id=? AND external_id=?")
     .bind(a.id,merchantId,clientId,externalId).first();
   if(!saved||saved.state!==state||saved.notice_status!==notice.status||saved.provider_reference!==a.provider_reference||saved.amount_idr!==a.invoice_amount||saved.claimed_at!==nowMs||saved.completed_at!==completedAt||saved.paid_at_ms!==paidAtMs)return result('review_required');
   return result(state==='review'?'review_required':state);
  }catch{return result('review_required');}
 }});
}
