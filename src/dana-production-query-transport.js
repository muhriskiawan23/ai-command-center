// Offline contract candidate. No default fetch, no mounted route, no commercial authorization.
// Origin must be independently confirmed against merchant production credentials before release.
import {signDanaSnap,strictMinify} from './dana-snap-signature.js';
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
 return strictMinify(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)).parsed;
}
function reversalAmbiguous(p){
 const detail=p.additionalInfo?.amountDetail;
 for(const name of ['refundAmount','chargebackAmount','voidAmount']){
  if(detail&&Object.hasOwn(detail,name)){
   const amount=detail[name];
   if(amount?.currency!=='IDR'||amount.value!=='0.00')return true;
  }
 }
 const status=p.additionalInfo?.statusDetail;
 return !!status&&(status.frozen===true||status.cancelled===true||(status.acquirementStatus!==undefined&&status.acquirementStatus!=='SUCCESS'));
}

export function createDanaProductionQueryTransport({mode,apiOrigin,merchantId,clientId,channelId,storeId,key,fetchImpl,clock=Date.now}={}){
 if(mode!=='isolated-review'||apiOrigin!=='https://api.saas.dana.id'||!id(merchantId,64)||!id(clientId,36)||!id(channelId,5)||typeof fetchImpl!=='function')throw new TypeError('Invalid isolated transport configuration');
 return async function queryPayment({invoice}={}){
  let o,c,now,body,signature,stamp,url;
  try{
   o=structuredClone(invoice);now=clock();
   check(o.environment==='production'&&o.provider==='dana'&&o.state==='pending'&&o.refundHold===false&&o.merchantId===merchantId&&o.clientId===clientId&&Object.hasOwn(CONTRACTS,o.mode));
   c=CONTRACTS[o.mode];check(id(o.attemptId,o.mode==='qris'?25:64)&&id(o.providerReference,64)&&Number.isSafeInteger(o.amountIdr)&&o.amountIdr>0&&Number.isSafeInteger(now)&&Number.isSafeInteger(o.issuedMs)&&Number.isSafeInteger(o.expiresMs)&&o.issuedMs<o.expiresMs);
   const data={originalPartnerReferenceNo:o.attemptId,originalReferenceNo:o.providerReference,serviceCode:c.service,merchantId,amount:{value:o.amountIdr+'.00',currency:'IDR'}};
   if(o.mode==='qris'){check(id(storeId,64)&&o.storeId===storeId);data.externalStoreId=storeId;}
   body=JSON.stringify(data);stamp=new Date(now+25200000).toISOString().slice(0,19)+'+07:00';
   signature=await signDanaSnap({key,path:c.path,rawBody:body,timestamp:stamp});url=apiOrigin+c.path;
  }catch{return unresolved('request_rejected');}
  const abort=new AbortController();let timer;
  const work=async()=>{
   const r=await fetchImpl(url,{method:'POST',redirect:'error',signal:abort.signal,body,headers:{'Content-Type':'application/json',Accept:'application/json','X-TIMESTAMP':stamp,'X-SIGNATURE':signature,'X-PARTNER-ID':clientId,'X-EXTERNAL-ID':crypto.randomUUID().replaceAll('-',''),'CHANNEL-ID':channelId,ORIGIN:'https://app.getborai.com'}});
   check(r instanceof Response&&!r.redirected&&r.url===url);
   if(r.status!==200){if(r.body)void r.body.cancel().catch(()=>{});return unresolved('provider_http_not_success');}
   check(Math.abs(timestamp(r.headers.get('x-timestamp'))-now)<=300000);
   const p=await readBounded(r),amount=o.amountIdr+'.00';
   check(p.responseCode==='2005500'&&p.originalPartnerReferenceNo===o.attemptId&&p.originalReferenceNo===o.providerReference&&p.serviceCode===c.service);
   check(p.transAmount?.value===amount&&p.transAmount?.currency==='IDR'&&(!Object.hasOwn(p,'amount')||(p.amount?.value===amount&&p.amount?.currency==='IDR'))&&(!Object.hasOwn(p,'merchantId')||p.merchantId===merchantId));
   if(p.latestTransactionStatus!=='00'||reversalAmbiguous(p))return unresolved('non_paid_or_reversal_requires_review');
   const paidAtMs=timestamp(p.paidTime),completedMs=clock();check(Number.isSafeInteger(paidAtMs)&&Number.isSafeInteger(completedMs)&&paidAtMs>=o.issuedMs&&paidAtMs<o.expiresMs&&paidAtMs<=completedMs);
   return Object.freeze({environment:'production',status:'paid_candidate',authorization:'not_granted',requiresAtomicSettlement:true,orderId:o.attemptId,providerReference:o.providerReference,merchantId,clientId,mode:o.mode,amountIdr:o.amountIdr,currency:'IDR',paidAtMs,completedMs});
  };
  try{return await Promise.race([work(),new Promise(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(unresolved('transport_timeout'));},DEADLINE);})]);}
  catch{return unresolved('transport_or_response_unverified');}
  finally{clearTimeout(timer);abort.abort();}
 };
}
