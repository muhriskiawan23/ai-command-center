// Production contract candidate: no HTTP calls, persistence or entitlement grants.
// The input invoice and independent status response must be owned by server code.
import {officialPlan,BOR_OFFICIAL_CATALOG_VERSION} from './official-plan-catalog.js';
import {assertMidtransPaymentMatchesOrder} from './midtrans-amount.js';
import {classifyMidtransStatus} from './midtrans-status.js';
import {verifyMidtransNotificationSignature} from './midtrans-signature.js';
import {MIDTRANS_RETURN_PATH} from './payment-provider-switch.js';
const orderId=/^bor-mid-[a-f0-9]{32}$/;
const id=/^[A-Za-z0-9._-]{1,100}$/;
const validId=x=>typeof x==='string'&&id.test(x);
const time=x=>Number.isSafeInteger(x)&&x>0;
const hold=()=>Object.freeze({result:'review_required',commercialEntitlement:false});
function validateInvoice(invoice) {
 if(!invoice||invoice.provider!=='midtrans'||invoice.environment!=='production'||invoice.state!=='pending'||invoice.currency!=='IDR'||typeof invoice.orderId!=='string'||!orderId.test(invoice.orderId)||!validId(invoice.merchantId)||!validId(invoice.ownerId)||invoice.catalogVersion!==BOR_OFFICIAL_CATALOG_VERSION||!time(invoice.issuedMs)||!time(invoice.expiresMs)||invoice.expiresMs!==invoice.issuedMs+900000)throw TypeError('Invalid Midtrans invoice');
 const plan=officialPlan(invoice.sku);
 if(invoice.amountIdr!==Number(plan.priceIdr)||invoice.grantUnits!==plan.credits*1000)throw TypeError('Invoice does not match official catalog');
 return plan;
}
export function prepareMidtransSnapOrder(invoice,nowMs) {
 validateInvoice(invoice);
 if(!time(nowMs)||nowMs<invoice.issuedMs||nowMs>=invoice.expiresMs)throw TypeError('Invoice outside issuance window');
 const duration=Math.floor((invoice.expiresMs-nowMs)/60000);
 if(duration<1)throw TypeError('Insufficient invoice validity');
 // Only contract preparation. Calling Snap or allowing commercial settlement
 // additionally requires the approved fee policy and durable provider journal.
 return Object.freeze({transaction_details:Object.freeze({order_id:invoice.orderId,gross_amount:invoice.amountIdr}),expiry:Object.freeze({unit:'minutes',duration}),callbacks:Object.freeze({finish:'https://app.getborai.com'+MIDTRANS_RETURN_PATH})});
}
export async function assessMidtransCommercialPaidCandidate({invoice,notice,statusResponse,signatureSecretKey}={}) {
 try {
  validateInvoice(invoice);
  if(typeof signatureSecretKey!=='string'||!signatureSecretKey.trim()||/^(SB-)?Mid-server-/.test(signatureSecretKey)||!await verifyMidtransNotificationSignature(notice,signatureSecretKey))return hold();
  for(const p of [notice,statusResponse]) {
   assertMidtransPaymentMatchesOrder(invoice,p,'production');
   if(p.merchant_id!==invoice.merchantId||p.status_code!=='200'||!validId(p.transaction_id)||classifyMidtransStatus(p).kind!=='paid_candidate')return hold();
  }
  if(statusResponse.currency!=='IDR'||(notice.currency!==undefined&&notice.currency!=='IDR')||notice.transaction_id!==statusResponse.transaction_id||notice.transaction_status!==statusResponse.transaction_status)return hold();
  // This is screening only, not an independently authenticated transport, paid
  // time proof, merchant approval, replay guard or an atomic settlement.
  return Object.freeze({result:'billing_review_candidate',provider:'midtrans',orderId:invoice.orderId,providerTransactionId:statusResponse.transaction_id,amountIdr:invoice.amountIdr,requiresPaidTimeProof:true,requiresAtomicSettlement:true,commercialEntitlement:false});
 }catch{return hold();}
}
