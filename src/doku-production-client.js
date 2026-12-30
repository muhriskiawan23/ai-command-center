import {parseIdrAmount} from './doku-order-core.js';
import {signDokuRequest} from './doku-signature.js';
import {dokuPlan,DOKU_CATALOG_VERSION} from './doku-plan-catalog.js';
const origin='https://api.doku.com';
// Expose only a bounded status code; never provider response bodies, keys or signatures.
export class DokuProductionHttpError extends Error {
 constructor(status){super('DOKU production request failed');this.name='DokuProductionHttpError';this.status=status;}
}
export class DokuProductionPhaseError extends Error {
 constructor(code){super('DOKU production request not confirmed');this.name='DokuProductionPhaseError';this.code=code;}
}
// The prefix distinguishes new replay-safe invoices from legacy invoices whose Request-Id was not retained.
export const isReplayableProductionInvoice=id=>typeof id==='string'&&/^borprd1[a-f0-9]{23}$/.test(id);
export function validateDokuProductionCheckoutUrl(value){
 if(typeof value!=='string'||!value.trim())throw new DokuProductionPhaseError('checkout_url_missing');
 let url;
 try{url=new URL(value);}catch{throw new DokuProductionPhaseError('checkout_url_syntax');}
 if(url.origin!=='https://checkout.doku.com'||url.username||url.password)throw new DokuProductionPhaseError('checkout_url_origin');
 // DOKU has used both checkout/link and versioned checkout-link routes; keep the checkout route family.
 // The authenticated merchant API response must point to the exact production origin.
 if(!/^\/checkout-link-v2\/[A-Za-z0-9._~+=-]+\/?$/.test(url.pathname)||url.search||url.hash)throw new DokuProductionPhaseError('checkout_url_path');
 return url.href;
}
export function createDokuProductionClient({clientId,secret,enabled=false,transport=fetch}){
 if(enabled!==true||!clientId||!secret) throw new Error('production disabled or missing credentials');
 async function request(method,target,payload,{requestKey}={}){
  const body=payload===undefined?undefined:new TextEncoder().encode(JSON.stringify(payload));
  const requestId=requestKey??crypto.randomUUID(),timestamp=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  let signature;
  try{signature=await signDokuRequest({clientId,requestId,timestamp,target,method,body},secret);}
  catch{throw new DokuProductionPhaseError('signing');}
  // Explicit timeout works in Workers and Node, and is cleared even on failure.
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
   let response;
   // Workers with compatibility dates before 2026-12-22 reject redirect:'error'
   // before sending the request. Manual mode works on that runtime and never follows redirects.
   try{response=await transport(origin+target,{method,redirect:'manual',signal:controller.signal,headers:{'Client-Id':clientId,'Request-Id':requestId,'Request-Timestamp':timestamp,Signature:signature,'Content-Type':'application/json'},body});}
   catch{throw new DokuProductionPhaseError(controller.signal.aborted?'timeout':'transport');}
   // Reject all non-2xx responses, including redirects; never follow Location with merchant headers.
   // Live 409 is retained for reconciliation; never re-submit an uncertain request.
   if(!response.ok) throw new DokuProductionHttpError(response.status);
   try{return await response.json();}
   catch{throw new DokuProductionPhaseError(controller.signal.aborted?'timeout':'response_format');}
  }finally{clearTimeout(timer);}
 }
 function invoice(value){if(!isReplayableProductionInvoice(value)) throw new TypeError('invalid production invoice');return value;}
 return Object.freeze({
  async checkout(order,{onMatchedResponse}={}){
   const plan=dokuPlan(order.sku);
   if(order.catalogVersion!==DOKU_CATALOG_VERSION||order.status!=='pending'||order.currency!=='IDR'||order.amountIdr!==plan.amountIdr) throw new Error('invalid order snapshot');
   const id=invoice(order.invoiceId);
   const result=await request('POST','/checkout/v1/payment',{order:{amount:plan.amountIdr,invoice_number:id,currency:'IDR',auto_redirect:false},payment:{payment_due_date:60,payment_method_types:['VIRTUAL_ACCOUNT_BRI']}},isReplayableProductionInvoice(id)?{requestKey:'bor-checkout-'+id}:undefined);
   const data=result?.response;
   if(data?.order?.invoice_number!==id||parseIdrAmount(data?.order?.amount)!==plan.amountIdr||data?.order?.currency!=='IDR') throw new DokuProductionPhaseError('checkout_mismatch');
   const url=validateDokuProductionCheckoutUrl(data.payment?.url);
   if(onMatchedResponse)await onMatchedResponse(url);
   return {url,expiredDate:data.payment?.expired_date};
  },
  async checkStatus(invoiceId){
   // Raw response only: never grants credits. Reconciliation and response validation remain mandatory.
   return request('GET','/orders/v1/status/'+invoice(invoiceId));
  }
 });
}
// No automatic retries or settlement; only the explicitly gated production billing route calls this client.
