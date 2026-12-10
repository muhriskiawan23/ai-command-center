// Sandbox-only server adapter; not mounted to a route or settlement ledger.
import {prepareDanaRequest,screenDanaQuery} from './dana-payment-contracts.js';
import {strictMinify} from './dana-snap-signature.js';
const API='https://api.sandbox.dana.id';
const LIMIT=65536;
const DEADLINE=8000;
const id=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const unresolved=reason=>Object.freeze({result:'unverified',reason,authorization:'not_granted'});
function check(ok){if(!ok)throw new Error('Invalid sandbox transport response');}
function timestamp(value){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(value))return NaN;
 const ms=Date.parse(value);
 return Number.isFinite(ms)&&new Date(ms+25200000).toISOString().slice(0,19)===value.slice(0,19)?ms:NaN;
}
async function readBounded(r){
 check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers.get('content-type')||''));
 const len=r.headers.get('content-length');
 check(len===null||(/^\d+$/.test(len)&&Number(len)<=LIMIT));
 check(r.body!==null);
 const reader=r.body.getReader(),chunks=[];
 let n=0;
 try {
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   n+=value.length;
   if(n>LIMIT){void reader.cancel().catch(()=>{});throw new Error('Response limit');}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 const bytes=new Uint8Array(n);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 return strictMinify(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)).parsed;
}
// Optional metadata may be absent, but explicitly malformed reversal fields
// are ambiguous evidence and must not produce a paid candidate.
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function reversalAmbiguous(p){
 if(!Object.hasOwn(p,'additionalInfo'))return false;
 const info=p.additionalInfo;
 if(!record(info))return true;
 if(Object.hasOwn(info,'amountDetail')){
  const detail=info.amountDetail;
  if(!record(detail))return true;
  for(const name of ['refundAmount','chargebackAmount','voidAmount']){
   if(Object.hasOwn(detail,name)){
    const amount=detail[name];
    if(!record(amount)||amount.currency!=='IDR'||amount.value!=='0.00')return true;
   }
  }
 }
 if(Object.hasOwn(info,'statusDetail')){
  const status=info.statusDetail;
  if(!record(status))return true;
  for(const name of ['frozen','cancelled']){
   if(Object.hasOwn(status,name)&&status[name]!==false)return true;
  }
  if(Object.hasOwn(status,'acquirementStatus')&&status.acquirementStatus!=='SUCCESS')return true;
 }
 return false;
}
// Only a trusted server may supply credentials, persisted order and fetch implementation.
// No automatic retries: callers must persist exact attempt + request payload and
// reconcile timeouts before replaying with the same order reference.
export function createDanaSandboxTransport({merchantId,clientId,key,fetchImpl=globalThis.fetch}){
 if(!id(merchantId,64)||!id(clientId,36)||typeof fetchImpl!=='function')throw new Error('Invalid sandbox configuration');
 const scopedMerchant=merchantId,scopedClient=clientId,send=fetchImpl;
 return Object.freeze({async execute({order,operation,externalId,channelId,nowMs=Date.now()}){
  let snapshot,request;
  try{
   snapshot=structuredClone(order);
   check(snapshot.merchantId===scopedMerchant&&snapshot.clientId===scopedClient&&snapshot.provider==='dana'&&snapshot.environment==='sandbox');
   if(operation==='query')check(id(snapshot.providerReference,64));
   request=await prepareDanaRequest({order:snapshot,operation,key,externalId,channelId,nowMs});
   check(new URL(request.url).origin===API);
  }catch{return unresolved('request_rejected');}
  const abort=new AbortController();
  let timer;
  const work=async()=>{
   const r=await send(request.url,{method:'POST',headers:{...request.headers,Accept:'application/json'},body:request.body,redirect:'error',signal:abort.signal});
   check(r instanceof Response&&!r.redirected&&r.url===request.url);
   if(r.status!==200){if(r.body)void r.body.cancel().catch(()=>{});return unresolved('provider_http_not_success');}
   const responseTime=timestamp(r.headers.get('x-timestamp'));
   check(Number.isFinite(responseTime)&&Math.abs(responseTime-nowMs)<=300000);
   const p=await readBounded(r);
   if(operation==='create'){
    const code=snapshot.mode==='hosted'?'2005400':'2004700';
    if(p.responseCode!==code||p.partnerReferenceNo!==snapshot.orderId||!id(p.referenceNo,64))return unresolved('create_response_unmatched');
    // No checkout URL or raw QR content exposure before separate provider output review.
    return Object.freeze({result:'order_reference_candidate',providerReference:p.referenceNo,orderId:snapshot.orderId,mode:snapshot.mode,authorization:'not_granted',requiresDurableBinding:true});
   }
   const match=screenDanaQuery(snapshot,p);
   if(!match.matched)return unresolved('query_response_unmatched');
   let paidAtMs=null;
   if(match.status==='paid_candidate'){
    const paidAt=timestamp(p.paidTime);
    if(!Number.isFinite(paidAt)||!Number.isSafeInteger(snapshot.expiresAtMs)||paidAt>=snapshot.expiresAtMs||paidAt>nowMs||reversalAmbiguous(p))return unresolved('paid_response_requires_review');
    paidAtMs=paidAt;
   }
   return Object.freeze({result:'query_candidate',status:match.status,orderId:snapshot.orderId,providerReference:snapshot.providerReference,mode:snapshot.mode,paidAtMs,authorization:'not_granted',requiresAtomicSettlement:true});
  };
  try{
   // Timer bounds fetch AND streamed body. Abort the underlying native fetch.
   return await Promise.race([work(),new Promise(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(unresolved('transport_timeout'));},DEADLINE);})]);
  }catch{return unresolved('transport_or_response_unverified');}
  finally{clearTimeout(timer);abort.abort();}
 }});
}
