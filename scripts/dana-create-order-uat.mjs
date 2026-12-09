// Explicitly opted-in DANA sandbox Create Order scenarios. Never a production checkout.
import {createPrivateKey,createHash,sign,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const path='/payment-gateway/v1.0/debit/payment-host-to-host.htm';
const url='https://api.sandbox.dana.id'+path;
const valid=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const check=(ok)=>{if(!ok)throw Error('Sandbox UAT precondition failed');};
const timestamp=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
function config(e){
 check(e.ENV==='sandbox'&&e.DANA_UAT_CONFIRM==='sandbox-create-order-only'&&e.ORIGIN===origin&&e.NODE_TLS_REJECT_UNAUTHORIZED!=='0');
 check(valid(e.MERCHANT_ID,64)&&valid(e.X_PARTNER_ID,36)&&valid(e.CHANNEL_ID,5)&&typeof e.MCC==='string'&&/^\d{4}$/.test(e.MCC));
 check(valid(e.EXTERNAL_SHOP_ID,64)&&typeof e.PRIVATE_KEY==='string'&&e.PRIVATE_KEY.length<=4096);
 const s=e.PRIVATE_KEY.trim();let key;
 if(s.startsWith('-----BEGIN PRIVATE KEY-----')&&s.endsWith('-----END PRIVATE KEY-----'))key=createPrivateKey(s);
 else {const b=s.replace(/[\r\n]/g,'');check(/^[A-Za-z0-9+/]+={0,2}$/.test(b)&&b.length%4===0);const der=Buffer.from(b,'base64');check(der.toString('base64')===b);key=createPrivateKey({key:der,format:'der',type:'pkcs8'});}
 check(key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails?.modulusLength===2048);
 return {key,merchant:e.MERCHANT_ID,partner:e.X_PARTNER_ID,channel:e.CHANNEL_ID,mcc:e.MCC,shop:e.EXTERNAL_SHOP_ID};
}
async function jsonBounded(r){
 check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers.get('content-type')||'')&&r.body);
 const reader=r.body.getReader();let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536){void reader.cancel().catch(()=>{});throw Error('Response too large');}chunks.push(value);}}finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
export async function runDanaCreateOrderUat(env,{send=fetch,clock=Date.now}={}){
 const result={sandboxOnly:true,commercialEntitlement:false,scenarios:[],complete:false};
 let c;try{c=config(env);}catch{return {...result,blocked:'configuration'};}
 const newRef=()=>randomUUID().replaceAll('-','').slice(0,25);
 const firstRef=newRef();
 const makeBody=(ref,expiry)=>({partnerReferenceNo:ref,merchantId:c.merchant,amount:{value:'10000.00',currency:'IDR'},externalStoreId:c.shop,validUpTo:expiry,urlParams:[{url:origin+'/checkout/return',type:'PAY_RETURN',isDeeplink:'N'},{url:origin+'/v1.0/debit/notify',type:'NOTIFICATION',isDeeplink:'N'}],additionalInfo:{order:{orderTitle:'BOR AI sandbox UAT',scenario:'REDIRECT'},mcc:c.mcc,envInfo:{sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'}}});
 const expiry=timestamp(clock()+600000);
 const plans=[['CreateOrderRedirect','2005400',firstRef],['CreateOrderInconsistentRequest','4045418',firstRef],['CreateOrderInvalidFieldFormat','4005401',newRef()],['CreateOrderInvalidMandatoryField','4005402',newRef()],['CreateOrderUnauthorized','4015400',newRef()]];
 for(const [name,expected,reference] of plans){
  const report={name,expected,reference,passed:false};result.scenarios.push(report);
  const body=makeBody(reference,expiry);
  if(name==='CreateOrderInconsistentRequest')body.amount.value='11000.00';
  if(name==='CreateOrderInvalidFieldFormat')body.amount.value='10000';
  const raw=JSON.stringify(body),ts=timestamp(clock());
  const digest=createHash('sha256').update(raw).digest('hex');
  const sig=sign('RSA-SHA256',Buffer.from('POST:'+path+':'+digest+':'+ts),c.key).toString('base64');
  const headers={'Content-Type':'application/json',Accept:'application/json','X-TIMESTAMP':ts,'X-SIGNATURE':sig,'X-PARTNER-ID':c.partner,'X-EXTERNAL-ID':randomUUID(),'CHANNEL-ID':c.channel,ORIGIN:origin};
  if(name==='CreateOrderInvalidMandatoryField')delete headers['X-TIMESTAMP'];
  if(name==='CreateOrderUnauthorized')headers['X-SIGNATURE']=Buffer.alloc(256).toString('base64');
  const controller=new AbortController();let timer;
  const task=async()=>{const r=await send(url,{method:'POST',headers,body:raw,redirect:'error',signal:controller.signal});check(r instanceof Response&&!r.redirected&&r.url===url);const data=await jsonBounded(r);const code=typeof data?.responseCode==='string'&&/^\d{7}$/.test(data.responseCode)?data.responseCode:null;let matches=code===expected&&r.status===Number(expected.slice(0,3));if(expected==='2005400'){matches=matches&&data.partnerReferenceNo===reference&&valid(data.referenceNo,64)&&typeof data.webRedirectUrl==='string'&&data.webRedirectUrl.startsWith('https://');}return {httpStatus:r.status,responseCode:code,passed:!!matches};};
  try{Object.assign(report,await Promise.race([task(),new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Timeout'));},8000);})]));}catch{report.failure='response_unverified';}finally{clearTimeout(timer);controller.abort();}
  if(!report.passed)return {...result,blocked:'scenario_failed_or_ambiguous'};
 }
 return {...result,complete:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const result=await runDanaCreateOrderUat(process.env);console.log(JSON.stringify(result));if(!result.complete)process.exitCode=1;}catch{console.error('DANA sandbox UAT stopped; no raw request or response logged');process.exitCode=1;}
}
