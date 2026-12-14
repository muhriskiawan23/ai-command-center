// Server-owned isolated claim only. No routes, provider calls, finance writes or payment authority.
import {buildDanaRefund} from './dana-refund-contracts.js';
const id=(x,n=64)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const hold=()=>Object.freeze({result:'review_required',authorization:'not_granted',refundExecuted:false});
export async function claimDanaSandboxRefund(env,{invoiceId,ownerId,partnerRefundNo,nowMs}={}){
 try{
  if(env?.DANA_SANDBOX_ENVIRONMENT!=='sandbox'||env?.BOR_DANA_REFUND_CLAIM_ENABLED!=='true'||!id(invoiceId)||!id(ownerId)||!id(partnerRefundNo)||!Number.isSafeInteger(nowMs))return hold();
  const db=env.DANA_SANDBOX_DB,merchantId=env.DANA_SANDBOX_MERCHANT_ID,clientId=env.DANA_SANDBOX_CLIENT_ID;
  if(!db?.prepare||[env.DB,env.BILLING_DB,env.BILLING_SHADOW_DB,env.COMPANY_FINANCE_FIXTURE_DB].includes(db)||!id(merchantId)||!id(clientId,36))return hold();
  const row=await db.prepare("SELECT a.*,i.amount_idr,q.paid_at_ms,q.completed_at FROM dana_sandbox_invoices i JOIN dana_sandbox_attempts a ON a.invoice_id=i.id JOIN dana_sandbox_notify_queries q ON q.attempt_id=a.id AND q.merchant_id=a.merchant_id AND q.client_id=a.client_id AND q.provider_reference=a.provider_reference AND q.amount_idr=i.amount_idr WHERE i.id=? AND i.owner_id=? AND a.merchant_id=? AND a.client_id=? AND a.state='reference_bound' AND q.state='matched_paid_candidate' AND q.notice_status='00' AND q.completed_at<=? AND NOT EXISTS(SELECT 1 FROM dana_sandbox_attempts b WHERE b.invoice_id=i.id AND b.id<>a.id AND b.state<>'prepared')").bind(invoiceId,ownerId,merchantId,clientId,nowMs).first();
  if(!row||row.invoice_id!==invoiceId||row.merchant_id!==merchantId||row.client_id!==clientId)return hold();
  const s=JSON.parse(row.order_snapshot);
  if(s.orderId!==row.id||s.merchantId!==merchantId||s.clientId!==clientId||s.mode!==row.mode||s.amountIdr!==row.amount_idr||s.environment!=='sandbox'||s.provider!=='dana'||s.currency!=='IDR')return hold();
  const order={provider:'dana',environment:'sandbox',mode:row.mode,state:'matched_paid_candidate',merchantId,clientId,orderId:row.id,providerReference:row.provider_reference,originalExternalId:row.external_id,currency:'IDR',amountIdr:row.amount_idr,paidAtMs:row.paid_at_ms,...(s.storeId!==undefined?{storeId:s.storeId}:{})};
  const intent={partnerRefundNo,amountIdr:row.amount_idr,requestedAtMs:nowMs};
  buildDanaRefund(order,intent); // Validate before claiming. No caller-supplied amounts or references.
  const values=[invoiceId,row.id,merchantId,clientId,row.provider_reference,partnerRefundNo,row.amount_idr,nowMs];
  const w=await db.prepare('INSERT INTO dana_sandbox_refund_claims VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING').bind(...values).run();
  if(w?.meta?.changes!==1)return hold(); // No replay grants another dispatch opportunity.
  const saved=await db.prepare('SELECT r.* FROM dana_sandbox_refund_claims r JOIN dana_sandbox_invoices i ON i.id=r.invoice_id WHERE r.invoice_id=? AND i.owner_id=?').bind(invoiceId,ownerId).first();
  if(!saved||['invoice_id','attempt_id','merchant_id','client_id','provider_reference','partner_refund_no','amount_idr','claimed_at'].some((k,i)=>saved[k]!==values[i]))return hold();
  return Object.freeze({result:'refund_claim_retained',authorization:'not_granted',refundExecuted:false,requiresReconciliation:true});
 }catch{return hold();}
}
