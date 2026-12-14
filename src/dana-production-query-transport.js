// Offline contract candidate. No default fetch, no mounted route, no commercial authorization.
// Origin must be independently confirmed against merchant production credentials before release.
import {danaQueryHasAmbiguousReversal} from './dana-payment-contracts.js';
import {signDanaSnap,strictMinify} from './dana-snap-signature.js';
import {DANA_PRODUCTION_ORIGIN,isValidAppOrigin} from './dana-commercial-origin.js';
const CONTRACTS=Object.freeze({hosted:{path:'/payment-gateway/v1.0/debit/status.htm',service:'54'},qris:{path:'/rest/v1.1/debit/status',service:'47'}});
const LIMIT=65536;
const DEADLINE=8000;
const id=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const unresolved=reason=>Object.freeze({result:'unverified',reason,authorization:'not_granted'});
function check(ok){if(!ok)throw new Error('Invalid production query response');}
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
 return strictMinify(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
}
function createQueryTransport({mode,apiOrigin,merchantId,clientId,channelId,storeId,key,fetchImpl,clock=Date.now,deadlineMs,origin=DANA_PRODUCTION_ORIGIN}={},commercial=false){
 if(!isValidAppOrigin(origin))throw new TypeError('Invalid app origin');
 if((commercial?mode!=='commercial-authorized-v1'||fetchImpl!==globalThis.fetch:mode!=='isolated-review')||apiOrigin!=='https://api.saas.dana.id'||!id(merchantId,64)||!id(clientId,36)||!id(channelId,5)||typeof fetchImpl!=='function')throw new TypeError('Invalid isolated transport configuration');
 return async function queryPayment({invoice,purpose='paid',originalExternalId}={}){
  let o,c,now,body,signature,stamp,url;
  try{
   o=structuredClone(invoice);now=clock();
   check(purpose==='paid'||purpose==='final-unpaid'||purpose==='recover-reference');
   const recovering=purpose==='recover-reference';
   check(recovering?o.providerReference===null&&id(originalExternalId,32)&&id(o.invoiceId,64):id(o.providerReference,64));
   check(o.environment==='production'&&o.provider==='dana'&&o.state==='pending'&&o.refundHold===false&&o.merchantId===merchantId&&o.clientId===clientId&&Object.hasOwn(CONTRACTS,o.mode));
   c=CONTRACTS[o.mode];check(id(o.attemptId,o.mode==='qris'?25:64)&&Number.isSafeInteger(o.amountIdr)&&o.amountIdr>0&&Number.isSafeInteger(now)&&Number.isSafeInteger(o.issuedMs)&&Number.isSafeInteger(o.expiresMs)&&o.issuedMs<o.expiresMs);
   const data={originalPartnerReferenceNo:o.attemptId,serviceCode:c.service,merchantId,amount:{value:o.amountIdr+'.00',currency:'IDR'}};
   if(recovering)data.originalExternalId=originalExternalId;else data.originalReferenceNo=o.providerReference;
   if(o.mode==='qris'){check(id(storeId,64)&&o.storeId===storeId);data.externalStoreId=storeId;}
   body=JSON.stringify(data);stamp=new Date(now+25200000).toISOString().slice(0,19)+'+07:00';
   signature=await signDanaSnap({key,path:c.path,rawBody:body,timestamp:stamp});url=apiOrigin+c.path;
  }catch{return unresolved('request_rejected');}
  const timeout=deadlineMs===undefined?DEADLINE:Math.min(DEADLINE,deadlineMs-clock());
  if(!Number.isFinite(timeout)||timeout<=0)return unresolved('transport_timeout');
  const abort=new AbortController();let timer;
  const work=async()=>{
   const r=await fetchImpl(url,{method:'POST',redirect:'manual',signal:abort.signal,body,headers:{'Content-Type':'application/json',Accept:'application/json','X-TIMESTAMP':stamp,'X-SIGNATURE':signature,'X-PARTNER-ID':clientId,'X-EXTERNAL-ID':crypto.randomUUID().replaceAll('-',''),'CHANNEL-ID':channelId,ORIGIN:origin}});
   check(r instanceof Response&&!r.redirected&&r.url===url);
   if(r.status!==200){if(r.body)void r.body.cancel().catch(()=>{});return unresolved('provider_http_not_success');}
   check(Math.abs(timestamp(r.headers.get('x-timestamp'))-now)<=300000);
   const {parsed:p,min}=await readBounded(r),amount=o.amountIdr+'.00';
   check(p.responseCode==='2005500'&&p.originalPartnerReferenceNo===o.attemptId&&(purpose==='recover-reference'?id(p.originalReferenceNo,64)&&p.originalExternalId===originalExternalId:p.originalReferenceNo===o.providerReference)&&p.serviceCode===c.service);
   check(p.transAmount?.value===amount&&p.transAmount?.currency==='IDR'&&(!Object.hasOwn(p,'amount')||(p.amount?.value===amount&&p.amount?.currency==='IDR'))&&(!Object.hasOwn(p,'merchantId')||p.merchantId===merchantId));
   if(purpose==='recover-reference'){
    // A positive matching lookup can restore the missing reference only.
    // Pending, paid and closed each require their normal subsequent handling.
    // "Not found", partial identity, or conflicting fields do not release an order.
    const completedMs=clock();
    check(['00','01','02','05'].includes(p.latestTransactionStatus)&&Number.isSafeInteger(completedMs)&&completedMs>=now&&now>=o.issuedMs);
    return Object.freeze({result:'reference_candidate',authorization:'not_granted',commercialEntitlement:false,invoiceId:o.invoiceId,merchantId,clientId,mode:o.mode,attemptId:o.attemptId,originalExternalId,providerReference:p.originalReferenceNo,amountIdr:o.amountIdr,observedMs:completedMs});
   }
   if(purpose==='final-unpaid'){
    // DANA Query Payment: 05 is closed; 07 alone is not proof of no collection.
    // Require explicit zero collection/reversal amounts, empty paid/confirmed
    // histories and a consistent cancellation time. Ambiguous responses stay held.
    const info=p.additionalInfo,amounts=info?.amountDetail,times=info?.timeDetail,status=info?.statusDetail;
    const money=(m,value)=>m?.currency==='IDR'&&m.value===value;
    const cancelledMs=timestamp(times?.cancelledTime),createdMs=timestamp(times?.createdTime),expiryMs=timestamp(times?.expiryTime),completedMs=clock();
    check(id(o.invoiceId,128)&&now>=o.expiresMs&&Number.isSafeInteger(completedMs)&&completedMs>=now&&p.latestTransactionStatus==='05'&&!Object.hasOwn(p,'paidTime')&&money(amounts?.orderAmount,amount)&&['payAmount','confirmAmount','refundAmount','chargebackAmount','voidAmount'].every(k=>money(amounts?.[k],'0.00'))&&Array.isArray(times?.paidTimes)&&times.paidTimes.length===0&&Array.isArray(times?.confirmedTimes)&&times.confirmedTimes.length===0&&Number.isSafeInteger(createdMs)&&createdMs>=o.issuedMs&&createdMs<o.expiresMs&&expiryMs===o.expiresMs&&Number.isSafeInteger(cancelledMs)&&cancelledMs>=createdMs&&cancelledMs<=completedMs&&status?.cancelled===true&&status?.frozen===false);
    const bytes=new TextEncoder().encode(JSON.stringify([merchantId,clientId,o.mode,o.invoiceId,o.attemptId,o.providerReference,o.amountIdr,cancelledMs]));
    const evidenceId='closed-'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
    return Object.freeze({authenticated:true,authoritative:true,status:'terminal_unpaid',paymentImpossible:true,invoiceId:o.invoiceId,merchantId,clientId,mode:o.mode,attemptId:o.attemptId,providerReference:o.providerReference,amountIdr:o.amountIdr,evidenceId,verifiedMs:completedMs,authorization:'not_granted'});
   }
   if(p.latestTransactionStatus!=='00'||danaQueryHasAmbiguousReversal(p))return unresolved('non_paid_or_reversal_requires_review');
   const paidAtMs=timestamp(p.paidTime),completedMs=clock();check(Number.isSafeInteger(paidAtMs)&&Number.isSafeInteger(completedMs)&&paidAtMs>=o.issuedMs&&paidAtMs<o.expiresMs&&paidAtMs<=completedMs);
   const querySha256=commercial?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([url,body,r.headers.get('x-timestamp'),min])))),x=>x.toString(16).padStart(2,'0')).join(''):undefined;
   return Object.freeze({environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:o.attemptId,providerReference:o.providerReference,merchantId,clientId,mode:o.mode,amountIdr:o.amountIdr,currency:'IDR',paidAtMs,completedMs,...(querySha256?{querySha256}:{})});
  };
  try{return await Promise.race([work(),new Promise(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(unresolved('transport_timeout'));},timeout);})]);}
  catch{return unresolved('transport_or_response_unverified');}
  finally{clearTimeout(timer);abort.abort();}
 };
}

export function createDanaProductionQueryTransport(opts){return createQueryTransport(opts,false);}
// Trusted server-only factory; the network adapter and DANA API host are fixed.
export function createDanaCommercialQueryTransport({merchantId,clientId,channelId,storeId,key,clock=Date.now,deadlineMs,origin=DANA_PRODUCTION_ORIGIN}={}){
 return createQueryTransport({mode:'commercial-authorized-v1',apiOrigin:'https://api.saas.dana.id',merchantId,clientId,channelId,storeId,key,clock,deadlineMs,origin,fetchImpl:globalThis.fetch},true);
}
