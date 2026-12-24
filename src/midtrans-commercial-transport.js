// Server-owned transport, separate from Sandbox Worker and DANA. No route
// imports this module yet. Review mode requires an injected transport, and
// cannot authorize an entitlement. Do not pass live credentials for fixtures.
import {prepareMidtransSnapOrder} from './midtrans-commercial-contract.js';
import {assertMidtransPaymentMatchesOrder} from './midtrans-amount.js';
import {classifyMidtransStatus} from './midtrans-status.js';
const origin='https://app.midtrans.com';
const api='https://api.midtrans.com';
const safeId=/^[A-Za-z0-9_-]{1,100}$/;
const snapPath=/^\/snap\/(?:v2\/vtweb|v[34]\/redirection)\/[a-f0-9-]{36}$/i;
const validKey=k=>typeof k==='string'&&/^Mid-server-[A-Za-z0-9_-]+$/.test(k);
const MAX=32768;
async function boundedJson(response,signal){
 const len=response.headers.get('content-length');
 if(len!==null&&(!/^\d+$/.test(len)||BigInt(len)>BigInt(MAX)))throw Error('invalid provider response size');
 const reader=response.body?.getReader();if(!reader)throw Error('missing provider body');
 const decoder=new TextDecoder('utf-8',{fatal:true});let size=0,body='';
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 if(signal.aborted)cancel();
 try{for(;;){const r=await reader.read();if(signal.aborted)throw Error('provider timeout');if(r.done)break;size+=r.value.byteLength;if(size>MAX)throw Error('provider response too large');body+=decoder.decode(r.value,{stream:true});}return JSON.parse(body+decoder.decode());}
 finally{signal.removeEventListener('abort',cancel);cancel();reader.releaseLock();}
}
export function createMidtransCommercialReviewTransport({mode,checkoutKey,statusKey,merchantId,fetchImpl,deadlineMs=8000}={}){
 if(mode!=='isolated-review'||!validKey(checkoutKey)||!validKey(statusKey)||checkoutKey===statusKey||!safeId.test(merchantId??'')||typeof fetchImpl!=='function'||fetchImpl===globalThis.fetch||!Number.isSafeInteger(deadlineMs)||deadlineMs<1||deadlineMs>8000)throw TypeError('isolated Midtrans review transport required');
 async function call(url,method,key,expected,body){
  const controller=new AbortController();let timer;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('provider deadline exceeded'));},deadlineMs);});
  try{const response=await Promise.race([fetchImpl(url,{method,redirect:'manual',signal:controller.signal,headers:{Authorization:'Basic '+btoa(key+':'),Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),timeout]);
   if(response?.status!==expected)throw Error('provider status unavailable');
   return await Promise.race([boundedJson(response,controller.signal),timeout]);
  }finally{clearTimeout(timer);controller.abort();}
 }
 return Object.freeze({
  async issue(invoice,nowMs){
   if(invoice?.merchantId!==merchantId)throw Error('invoice merchant mismatch');
   const body=prepareMidtransSnapOrder(invoice,nowMs);
   const receipt=await call(origin+'/snap/v1/transactions','POST',checkoutKey,201,body);
   const u=typeof receipt?.redirect_url==='string'&&URL.canParse(receipt.redirect_url)?new URL(receipt.redirect_url):null;
   if(!u||u.origin!==origin||u.username||u.password||u.hash||u.search||!snapPath.test(u.pathname))throw Error('unsafe Snap redirect');
   return Object.freeze({orderId:invoice.orderId,redirectUrl:u.href,commercialEntitlement:false});
  },
  async lookup(invoice,transactionId){
   // Query the notification's untrusted transaction id, checked independently,
   // not a client-supplied URL or an unscoped order lookup.
   if(invoice?.provider!=='midtrans'||invoice.environment!=='production'||invoice.merchantId!==merchantId||typeof transactionId!=='string'||!safeId.test(transactionId))throw Error('invalid production status scope');
   const result=await call(api+'/v2/'+encodeURIComponent(transactionId)+'/status','GET',statusKey,200);
   assertMidtransPaymentMatchesOrder(invoice,result,'production');
   if(result.merchant_id!==merchantId||result.transaction_id!==transactionId||result.currency!=='IDR'||result.status_code!=='200')throw Error('independent status mismatch');
   return Object.freeze({...result,classification:classifyMidtransStatus(result)});
  }
 });
}
