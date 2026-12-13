// Signed Create Order for isolated review and server-authorized commercial checkout.
import {signDanaSnap,strictMinify} from './dana-snap-signature.js';
import {danaInvoiceMatchesCatalog,isProratedDanaUpgrade} from './official-plan-catalog.js';
import {DANA_PRODUCTION_ORIGIN,isValidAppOrigin} from './dana-commercial-origin.js';
const api='https://api.saas.dana.id';
const paths=Object.freeze({hosted:'/payment-gateway/v1.0/debit/payment-host-to-host.htm',qris:'/v1.0/qr/qr-mpm-generate.htm'});
const id=(x,n)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const validTime=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
const stamp=x=>new Date(x+25200000).toISOString().slice(0,19)+'+07:00';
const check=x=>{if(!x)throw Error('DANA create contract rejected');};
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const unverified=()=>Object.freeze({result:'review_required',authorization:'not_granted',commercialEntitlement:false});
async function readResponse(r){
 check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers.get('content-type')||''));
 const len=r.headers.get('content-length');check(len===null||(/^\d+$/.test(len)&&Number(len)<=65536));
 const reader=r.body?.getReader();check(reader);let total=0;const parts=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;check(total<=65536);parts.push(value);}}
 finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
 return strictMinify(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)).parsed;
}
export function createDanaProductionCreateTransport({mode,merchantId,clientId,channelId,storeId,mcc,checkoutOrigin,key,fetchImpl,topupApproved=false,upgradeApproved=false,clock=Date.now,origin=DANA_PRODUCTION_ORIGIN}={}){
 if(!isValidAppOrigin(origin))throw Error('Invalid app origin');
 const commercial=mode==='commercial-authorized-v1';
 if((commercial?(fetchImpl!==globalThis.fetch||checkoutOrigin!=='https://m.dana.id'):mode!=='isolated-review')||!id(merchantId,64)||!id(clientId,36)||!id(channelId,5)||mcc!=='7372'||typeof fetchImpl!=='function'||typeof clock!=='function')throw Error('Isolated create transport required');
 const checkout=new URL(checkoutOrigin);if(checkout.protocol!=='https:'||checkout.origin!==checkoutOrigin)throw Error('Invalid checkout origin');
 const issued=new WeakSet();
 return Object.freeze({
 async prepare({invoice,externalId}={}){
  const i=structuredClone(invoice),now=clock();check(i?.provider==='dana'&&i.environment==='production'&&i.merchantId===merchantId&&i.clientId===clientId&&i.providerReference===null&&id(i.invoiceId,64)&&/^\d{6,64}$/.test(i.ownerId)&&Object.hasOwn(paths,i.mode)&&id(i.attemptId,i.mode==='qris'?25:64)&&id(externalId,36)&&validTime(now)&&validTime(i.issuedMs)&&validTime(i.expiresMs)&&i.expiresMs-i.issuedMs===900000&&now>=i.issuedMs&&Math.floor(now/1000)<Math.floor(i.expiresMs/1000));
  check(i.sku!=='topup'||(commercial&&topupApproved===true));
  check(!isProratedDanaUpgrade(i)||(commercial&&upgradeApproved===true));
  check(danaInvoiceMatchesCatalog(i));
  const amount={value:i.amountIdr+'.00',currency:'IDR'},expiry=stamp(i.expiresMs),path=paths[i.mode];
  const payload={partnerReferenceNo:i.attemptId,merchantId,amount};
  const envInfo={sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'};
  if(i.mode==='hosted')Object.assign(payload,{validUpTo:expiry,urlParams:[{url:origin+'/checkout/return',type:'PAY_RETURN',isDeeplink:'N'},{url:origin+'/v1.0/debit/notify',type:'NOTIFICATION',isDeeplink:'N'}],additionalInfo:{order:{orderTitle:'BOR AI '+i.sku,scenario:'REDIRECT'},mcc,envInfo}});
  else{check(id(storeId,64)&&i.storeId===storeId);Object.assign(payload,{storeId,validityPeriod:expiry,additionalInfo:{terminalSource:'MER',envInfo}});}
  const body=JSON.stringify(payload),timestamp=stamp(now),signature=await signDanaSnap({key,path,rawBody:body,timestamp});
  const request=Object.freeze({url:api+path,body,requestSha256:await digest(body),invoiceId:i.invoiceId,mode:i.mode,attemptId:i.attemptId,amountIdr:i.amountIdr,issuedMs:now,expiresMs:i.expiresMs,headers:Object.freeze({'Content-Type':'application/json',Accept:'application/json','X-TIMESTAMP':timestamp,'X-SIGNATURE':signature,'X-PARTNER-ID':clientId,'X-EXTERNAL-ID':externalId,'CHANNEL-ID':channelId,ORIGIN:origin})});
  issued.add(request);return request;
 },
 async sendPrepared(request){
  if(!issued.has(request))return unverified();issued.delete(request);
  const abort=new AbortController();let timer;
  const work=async()=>{
   const now=clock();check(validTime(now)&&now>=request.issuedMs&&now-request.issuedMs<=300000&&Math.floor(now/1000)<Math.floor(request.expiresMs/1000));
   const r=await fetchImpl(request.url,{method:'POST',headers:request.headers,body:request.body,redirect:'manual',signal:abort.signal});
   check(r instanceof Response&&!r.redirected&&r.url===request.url&&r.status===200);
   const ts=r.headers.get('x-timestamp'),ms=Date.parse(ts);check(validTime(ms)&&stamp(ms)===ts&&Math.abs(ms-now)<=300000);
   const p=await readResponse(r);
   check(p.responseCode===(request.mode==='hosted'?'2005400':'2004700')&&p.partnerReferenceNo===request.attemptId&&id(p.referenceNo,64)&&(!Object.hasOwn(p,'merchantId')||p.merchantId===merchantId));
   if(Object.hasOwn(p,'amount'))check(p.amount?.value===request.amountIdr+'.00'&&p.amount?.currency==='IDR');
   let artifact;
   if(request.mode==='hosted'){check(typeof p.webRedirectUrl==='string'&&p.webRedirectUrl.length<=2048);const u=new URL(p.webRedirectUrl);check(u.origin===checkout.origin&&!u.username&&!u.password&&!u.hash);artifact=u.href;}
   else{check(p.storeId===storeId&&typeof p.qrContent==='string'&&/^[ -~]{1,512}$/.test(p.qrContent));artifact=p.qrContent;}
   // The isolated adapter retains digest-only behavior. The commercial adapter
   // releases the artifact only after the invoice and reference are read back.
   return Object.freeze({result:'reference_observed',providerReference:p.referenceNo,artifactSha256:await digest(artifact),...(commercial?{artifact}:{}),authorization:'not_granted',commercialEntitlement:false});
  };
  try{return await Promise.race([work(),new Promise(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(unverified());},8000);})]);}
  catch{return unverified();}finally{clearTimeout(timer);abort.abort();}
 }
 });
}
