import {parseIdrAmount} from './doku-order-core.js';
import {signDokuRequest} from './doku-signature.js';
import {dokuPlan,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
const origin='https://api-sandbox.doku.com';
// Expose only a bounded status code; never provider response bodies, keys or signatures.
export class DokuSandboxHttpError extends Error {
 constructor(status){super('DOKU sandbox request failed');this.name='DokuSandboxHttpError';this.status=status;}
}
export function createDokuSandboxClient({clientId,secret,enabled=false,transport=fetch}){
 if(enabled!==true||!clientId||!secret) throw new Error('sandbox disabled or missing credentials');
 async function request(method,target,payload){
  const body=payload===undefined?undefined:new TextEncoder().encode(JSON.stringify(payload));
  const requestId=crypto.randomUUID(),timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const signature=await signDokuRequest({clientId,requestId,timestamp,target,method,body},secret);
  const response=await transport(origin+target,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature:signature,'Content-Type':'application/json'},body});
  if(!response.ok) throw new DokuSandboxHttpError(response.status);
  return response.json();
 }
 function invoice(value){if(typeof value!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(value)) throw new TypeError('invalid sandbox invoice');return value;}
 return Object.freeze({
  async checkout(order){
   const plan=dokuPlan(order.sku);
   if(order.catalogVersion!==DOKU_CATALOG_VERSION||order.status!=='pending'||order.currency!=='IDR'||order.amountIdr!==plan.amountIdr) throw new Error('invalid order snapshot');
   const id=invoice(order.invoiceId);
   const result=await request('POST','/checkout/v1/payment',{order:{amount:plan.amountIdr,invoice_number:id,currency:'IDR',auto_redirect:false},payment:{payment_due_date:60,payment_method_types:['VIRTUAL_ACCOUNT_BRI']}});
   const data=result?.response;
   if(data?.order?.invoice_number!==id||parseIdrAmount(data?.order?.amount)!==plan.amountIdr) throw new Error('checkout mismatch');
   const url=new URL(data.payment.url);
   if(url.origin!=='https://sandbox.doku.com'||url.username||url.password||!url.pathname.startsWith('/checkout-link-v2/')) throw new Error('unexpected checkout URL');
   return {url:url.href,expiredDate:data.payment.expired_date};
  },
  async checkStatus(invoiceId){
   // Raw response only: never grants credits. Reconciliation and response validation remain mandatory.
   return request('GET','/orders/v1/status/'+invoice(invoiceId));
  }
 });
}
// No HTTP routes, production host, automatic retries or settlement.
