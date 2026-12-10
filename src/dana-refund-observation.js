// Internal, sandbox-only response screening and evidence retention. Not a network
// adapter, merchant authentication, finance posting or authorization to refund.
import {screenDanaRefund} from './dana-refund-contracts.js';
const id=(x,n=64)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
const report=(result,extra={})=>Object.freeze({result,...extra,authorization:'not_granted',refundExecuted:false,requiresReconciliation:true,commercialEntitlement:false});
async function load(env,{invoiceId,ownerId,nowMs}){
 if(env?.DANA_SANDBOX_ENVIRONMENT!=='sandbox'||env?.BOR_DANA_REFUND_CLAIM_ENABLED!=='true'||env?.BOR_DANA_REFUND_OBSERVATION_ENABLED!=='true'||!id(invoiceId)||!id(ownerId)||!time(nowMs))throw Error('scope');
 const db=env.DANA_SANDBOX_DB,m=env.DANA_SANDBOX_MERCHANT_ID,c=env.DANA_SANDBOX_CLIENT_ID;
 if(!db?.prepare||[env.DB,env.BILLING_DB,env.BILLING_SHADOW_DB,env.COMPANY_FINANCE_FIXTURE_DB].includes(db)||!id(m)||!id(c,36))throw Error('binding');
 const r=await db.prepare('SELECT r.*,a.mode,a.external_id,a.order_snapshot,q.paid_at_ms FROM dana_sandbox_refund_claims r JOIN dana_sandbox_invoices i ON i.id=r.invoice_id JOIN dana_sandbox_attempts a ON a.id=r.attempt_id AND a.invoice_id=r.invoice_id AND a.merchant_id=r.merchant_id AND a.client_id=r.client_id AND a.provider_reference=r.provider_reference JOIN dana_sandbox_notify_queries q ON q.attempt_id=a.id AND q.merchant_id=r.merchant_id AND q.client_id=r.client_id AND q.provider_reference=r.provider_reference AND q.amount_idr=r.amount_idr WHERE r.invoice_id=? AND i.owner_id=? AND r.merchant_id=? AND r.client_id=? AND i.amount_idr=r.amount_idr AND a.state=\'reference_bound\' AND q.state=\'matched_paid_candidate\' AND q.notice_status=\'00\' AND r.claimed_at<=?').bind(invoiceId,ownerId,m,c,nowMs).first();
 if(!r||r.invoice_id!==invoiceId||r.merchant_id!==m||r.client_id!==c||!time(r.claimed_at)||!time(r.paid_at_ms)||r.claimed_at>nowMs||r.claimed_at<r.paid_at_ms)throw Error('claim');
 const s=JSON.parse(r.order_snapshot);
 if(s.provider!=='dana'||s.environment!=='sandbox'||s.orderId!==r.attempt_id||s.mode!==r.mode||s.merchantId!==m||s.clientId!==c||s.amountIdr!==r.amount_idr||s.currency!=='IDR')throw Error('snapshot');
 const order={provider:'dana',environment:'sandbox',state:'matched_paid_candidate',mode:r.mode,merchantId:m,clientId:c,orderId:r.attempt_id,providerReference:r.provider_reference,originalExternalId:r.external_id,currency:'IDR',amountIdr:r.amount_idr,paidAtMs:r.paid_at_ms,...(s.storeId!==undefined?{storeId:s.storeId}:{})};
 const intent={partnerRefundNo:r.partner_refund_no,amountIdr:r.amount_idr,requestedAtMs:r.claimed_at};
 return {db,r,order,intent};
}
// Only a trusted server workflow may supply a response. No response is trusted as
// authenticated here. Persist only normalized fields, never body/headers or keys.
export async function retainDanaRefundObservation(env,{invoiceId,ownerId,nowMs,httpStatus,body}={}){
 try{
  const {db,r,order,intent}=await load(env,{invoiceId,ownerId,nowMs});
  const screened=screenDanaRefund(order,intent,{httpStatus,body,observedAtMs:nowMs});
  const candidate=screened.result==='refund_response_candidate';
  const values=[invoiceId,r.merchant_id,r.partner_refund_no,screened.result,candidate?screened.providerRefundNo:null,candidate?screened.refundedAtMs:null,nowMs];
  const w=await db.prepare('INSERT INTO dana_sandbox_refund_observations VALUES(?,?,?,?,?,?,?)').bind(...values).run();
  if(w?.meta?.changes!==1)return report('review_required');
  const saved=await db.prepare('SELECT * FROM dana_sandbox_refund_observations WHERE invoice_id=?').bind(invoiceId).first();
  if(!saved||['invoice_id','merchant_id','partner_refund_no','state','provider_refund_no','refunded_at','observed_at'].some((k,i)=>saved[k]!==values[i]))return report('review_required');
  return report('observation_retained',{state:screened.result});
 }catch{return report('review_required');}
}
export async function readDanaRefundReview(env,input={}){
 try{
  const {db,r}=await load(env,input);
  const o=await db.prepare('SELECT * FROM dana_sandbox_refund_observations WHERE invoice_id=? AND merchant_id=? AND partner_refund_no=?').bind(r.invoice_id,r.merchant_id,r.partner_refund_no).first();
  if(!o)return report('claim_awaiting_reconciliation');
  if(o.invoice_id!==r.invoice_id||o.merchant_id!==r.merchant_id||o.partner_refund_no!==r.partner_refund_no||!time(o.observed_at)||o.observed_at<r.claimed_at||o.observed_at>input.nowMs||!['refund_response_candidate','pending_review','review_required'].includes(o.state))return report('review_required');
  if(o.state==='refund_response_candidate'?(!id(o.provider_refund_no)||!time(o.refunded_at)||o.refunded_at>o.observed_at||o.refunded_at<r.claimed_at-999||o.refunded_at<r.paid_at_ms-999||o.provider_refund_no===r.provider_reference||o.provider_refund_no===r.attempt_id):(o.provider_refund_no!==null||o.refunded_at!==null))return report('review_required');
  return report('observation_retained',{state:o.state,observedAtMs:o.observed_at});
 }catch{return report('review_required');}
}
