import {parseIdrAmount} from './doku-order-core.js';
import {signDokuRequest} from './doku-signature.js';
import {dokuPlan,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
const origin='https://api-sandbox.doku.com';
// Expose only a bounded status code; never provider response bodies, keys or signatures.
export class DokuSandboxHttpError extends Error {
 constructor(status){super('DOKU sandbox request failed');this.name='DokuSandboxHttpError';this.status=status;}
}
export class DokuSandboxPhaseError extends Error {
 constructor(code){super('DOKU sandbox request not confirmed');this.name='DokuSandboxPhaseError';this.code=code;}
}
// The prefix distinguishes new replay-safe invoices from legacy invoices whose Request-Id was not retained.
export const isReplayableSandboxInvoice=id=>typeof id==='string'&&/^borsbx1[a-f0-9]{23}$/.test(id);
export function validateDokuSandboxCheckoutUrl(value){
 if(typeof value!=='string'||!value.trim())throw new DokuSandboxPhaseError('checkout_url_missing');
 let url;
 try{url=new URL(value);}catch{throw new DokuSandboxPhaseError('checkout_url_syntax');}
 if(!['https://sandbox.doku.com','https://staging.doku.com'].includes(url.origin)||url.username||url.password)throw new DokuSandboxPhaseError('checkout_url_origin');
 // DOKU has used both checkout/link and versioned checkout-link routes; keep the checkout route family.
 // The provider's signed API response must still point to the exact sandbox origin.
 if(!(url.origin==='https://staging.doku.com'?/^\/checkout-link-v2\/[A-Za-z0-9._~+=-]+\/?$/:/^\/checkout(?:[-/][A-Za-z0-9._~+=-]+)+\/?$/).test(url.pathname)||url.search||url.hash)throw new DokuSandboxPhaseError('checkout_url_path');
 return url.href;
}
export function createDokuSandboxClient({clientId,secret,enabled=false,transport=fetch}){
 if(enabled!==true||!clientId||!secret) throw new Error('sandbox disabled or missing credentials');
 async function request(method,target,payload,{requestKey}={}){
  const body=payload===undefined?undefined:new TextEncoder().encode(JSON.stringify(payload));
  const requestId=requestKey??crypto.randomUUID(),timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  let signature;
  try{signature=await signDokuRequest({clientId,requestId,timestamp,target,method,body},secret);}
  catch{throw new DokuSandboxPhaseError('signing');}
  // Explicit timeout works in Workers and Node, and is cleared even on failure.
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
   let response;
   // Workers with compatibility dates before 2026-12-22 reject redirect:'error'
   // before sending the request. Manual mode works on that runtime and never follows redirects.
   try{response=await transport(origin+target,{method,redirect:'manual',signal:controller.signal,headers:{'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature:signature,'Content-Type':'application/json'},body});}
   catch{throw new DokuSandboxPhaseError(controller.signal.aborted?'timeout':'transport');}
   // Reject all non-2xx responses, including redirects; never follow Location with merchant headers.
   // DOKU documents 409 with the original response for identical idempotent requests.
   if(!response.ok&&!(requestKey&&response.status===409)) throw new DokuSandboxHttpError(response.status);
   try{return await response.json();}
   catch{throw new DokuSandboxPhaseError(controller.signal.aborted?'timeout':'response_format');}
  }finally{clearTimeout(timer);}
 }
 function invoice(value){if(typeof value!=='string'||!/^[A-Za-z0-9]{16,30}$/.test(value)) throw new TypeError('invalid sandbox invoice');return value;}
 return Object.freeze({
  async checkout(order,{onMatchedResponse}={}){
   const plan=dokuPlan(order.sku);
   if(order.catalogVersion!==DOKU_CATALOG_VERSION||order.status!=='pending'||order.currency!=='IDR'||order.amountIdr!==plan.amountIdr) throw new Error('invalid order snapshot');
   const id=invoice(order.invoiceId);
   const result=await request('POST','/checkout/v1/payment',{order:{amount:plan.amountIdr,invoice_number:id,currency:'IDR',auto_redirect:false},payment:{payment_due_date:60,payment_method_types:['VIRTUAL_ACCOUNT_BRI']}},isReplayableSandboxInvoice(id)?{requestKey:'bor-checkout-'+id}:undefined);
   const data=result?.response;
   if(data?.order?.invoice_number!==id||parseIdrAmount(data?.order?.amount)!==plan.amountIdr) throw new DokuSandboxPhaseError('checkout_mismatch');
   if(onMatchedResponse)await onMatchedResponse(data.payment?.url);
   return {url:validateDokuSandboxCheckoutUrl(data.payment?.url),expiredDate:data.payment?.expired_date};
  },
  async checkStatus(invoiceId){
   // Raw response only: never grants credits. Reconciliation and response validation remain mandatory.
   return request('GET','/orders/v1/status/'+invoice(invoiceId));
  }
 });
}
// No HTTP routes, production host, automatic retries or settlement.
