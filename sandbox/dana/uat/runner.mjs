// Dedicated private scheduled sandbox runner. No public API, no merchant secret output.
const API='https://api.sandbox.dana.id';
const ORIGIN='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const PATH='/payment-gateway/v1.0/debit/payment-host-to-host.htm';
const id=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const iso=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
const enc=new TextEncoder();
const check=x=>{if(!x)throw Error('UAT blocked');};
const wroteOne=result=>result?.success===true&&result.meta?.changes===1;
async function credentials(e,now){
 check(e.DANA_UAT_ENABLE==='sandbox-create-order-only'&&e.DANA_SANDBOX_ENVIRONMENT==='sandbox'&&id(e.DANA_UAT_RUN_ID,64));
 const end=Number(e.DANA_UAT_EXPIRES_MS);check(Number.isSafeInteger(end)&&end>now&&end-now<=900000);
 const merchant=e.DANA_SANDBOX_MERCHANT_ID,client=e.DANA_SANDBOX_CLIENT_ID,channel=e.DANA_SANDBOX_CHANNEL_ID,mcc=e.DANA_SANDBOX_HOSTED_MCC,shop=e.DANA_SANDBOX_QRIS_STORE_ID;
 check(id(merchant,64)&&id(client,36)&&id(channel,5)&&typeof mcc==='string'&&/^\d{4}$/.test(mcc)&&id(shop,64));
 check(typeof e.DANA_SANDBOX_PRIVATE_KEY==='string'&&e.DANA_SANDBOX_PRIVATE_KEY.length<=4096);
 const s=e.DANA_SANDBOX_PRIVATE_KEY.trim().replace(/^-----BEGIN PRIVATE KEY-----\s*/,'').replace(/\s*-----END PRIVATE KEY-----$/,'').replace(/[\r\n]/g,'');
 check(/^[A-Za-z0-9+/]+={0,2}$/.test(s)&&s.length%4===0);
 const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(s),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
 check(key.algorithm.modulusLength===2048);
 return {run:e.DANA_UAT_RUN_ID,end,merchant,client,channel,mcc,shop,key};
}
async function bounded(r){
 check(r.body&&/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers.get('content-type')||''));
 const reader=r.body.getReader();let n=0;const parts=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>65536){void reader.cancel().catch(()=>{});throw Error('UAT blocked');}parts.push(value);}}finally{reader.releaseLock();}
 const b=new Uint8Array(n);let i=0;for(const v of parts){b.set(v,i);i+=v.length;}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));
}
export async function run(env,{send=fetch,clock=Date.now,recovery=false}={}){
 let c;try{c=await credentials(env,clock());}catch{return 'blocked';}
 const db=env.DANA_SANDBOX_DB,started=clock();if(!db?.prepare||started>=c.end)return 'blocked';
 // The v2 runner has a distinct durable singleton and a database-enforced
 // prerequisite proving that the original reference was absent at DANA.
 const runs=recovery?'dana_uat_run_v2':'dana_uat_run_v1';
 const cases=recovery?'dana_uat_case_v2':'dana_uat_case_v1';
 // Singleton, not just per-run: a crashed/ambiguous run cannot be rearmed by changing ID.
 const claim=await db.prepare(`INSERT INTO ${runs}(slot,run_id,started_ms,state) VALUES(1,?,?,'claimed') ON CONFLICT(slot) DO NOTHING`).bind(c.run,started).run();
 if(claim?.success!==true)return 'blocked';
 if(claim.meta?.changes!==1)return 'already_claimed';
 const read=()=>db.prepare(`SELECT run_id,started_ms,state FROM ${runs} WHERE slot=1`).first();
 const saved=await read();if(saved?.run_id!==c.run||saved.started_ms!==started||saved.state!=='claimed')return 'blocked';
 const ref=()=>crypto.randomUUID().replaceAll('-','').slice(0,25),expiry=iso(started+600000);
 const scenarios=[['CreateOrderRedirect','2005400',ref()],['CreateOrderInconsistentRequest','4045418',ref()],['CreateOrderInvalidFieldFormat','4005401',ref()],['CreateOrderInvalidMandatoryField','4005402',ref()],['CreateOrderUnauthorized','4015400',ref()]];
 if(new Set(scenarios.map(x=>x[2])).size!==5)return 'blocked';
 for(let i=0;i<scenarios.length;i++){
  const [name,expected,reference]=scenarios[i];if(clock()>=c.end)break;
  const body={partnerReferenceNo:reference,merchantId:c.merchant,amount:{value:i===1?'1.00':i===2?'1500':i>=3?'15000.00':'1.00',currency:'IDR'},externalStoreId:i===0?c.shop:'',validUpTo:expiry,urlParams:[{url:ORIGIN+'/checkout/return',type:'PAY_RETURN',isDeeplink:'N'},{url:ORIGIN+'/v1.0/debit/notify',type:'NOTIFICATION',isDeeplink:'N'}],additionalInfo:{order:{orderTitle:'BOR AI sandbox UAT',scenario:i===0?'REDIRECT':'API'},mcc:c.mcc,envInfo:{sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'}}};
  if(i>0)body.payOptionDetails=[{payMethod:i>=3?'VIRTUAL_ACCOUNT':'BALANCE',payOption:i>=3?'VIRTUAL_ACCOUNT_BRI':'',transAmount:{...body.amount}}];
  const w=await db.prepare(`INSERT INTO ${cases}(seq,run_id,name,reference,expected,state) VALUES(?,?,?,?,?,'claimed')`).bind(i+1,c.run,name,reference,expected).run();
  if(!wroteOne(w))break;
  const evidence=await db.prepare(`SELECT * FROM ${cases} WHERE seq=? AND run_id=?`).bind(i+1,c.run).first();
  if(evidence?.name!==name||evidence.reference!==reference||evidence.expected!==expected||evidence.state!=='claimed'||clock()>=c.end)break;
  // Each case is durably claimed before any request. Conflict uses two requests
  // under one immutable claim; no retries, even if the seed response is uncertain.
  async function attempt(payload,expectedCode,{seed=false}={}){
   let status=null,code=null,passed=false;const controller=new AbortController();let timer;
   try{check(clock()<c.end);const raw=JSON.stringify(payload),ts=iso(clock()),message=crypto.randomUUID();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(raw))),x=>x.toString(16).padStart(2,'0')).join('');
    const sig=new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',c.key,enc.encode('POST:'+PATH+':'+digest+':'+ts)));
    const headers={'Content-Type':'application/json',Accept:'application/json','X-TIMESTAMP':ts,'X-SIGNATURE':btoa(String.fromCharCode(...sig)),'X-PARTNER-ID':c.client,'X-EXTERNAL-ID':message,'CHANNEL-ID':c.channel,ORIGIN};
    if(i===3)headers['X-TIMESTAMP']='';if(i===4)headers['X-SIGNATURE']=btoa(String.fromCharCode(...new Uint8Array(256)));
    check(clock()<c.end);
    const task=async()=>{const r=await send(API+PATH,{method:'POST',headers,body:raw,redirect:'manual',signal:controller.signal});check(r instanceof Response&&!r.redirected&&r.url===API+PATH);status=r.status;if(status>=300&&status<400){if(r.body)void r.body.cancel().catch(()=>{});return {status,code:null,passed:false};}const data=await bounded(r);const code=typeof data?.responseCode==='string'&&/^\d{7}$/.test(data.responseCode)?data.responseCode:null;let passed=code===expectedCode&&r.status===Number(expectedCode.slice(0,3));if(i===0||seed)passed=passed&&data.partnerReferenceNo===reference&&id(data.referenceNo,64);if(i===0)passed=passed&&typeof data.webRedirectUrl==='string'&&data.webRedirectUrl.startsWith('https://');if(!seed&&(i===1||i===2))passed=passed&&data.partnerReferenceNo===reference;return {status:r.status,code,passed:!!passed};};
    ({status,code,passed}=await Promise.race([task(),new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('timeout'));},Math.max(1,Math.min(8000,c.end-clock())));})]));
   }catch{}finally{clearTimeout(timer);controller.abort();}return {status,code,passed};
  }
  let outcome;
  if(i===1){
   const seed=await attempt(body,'2005400',{seed:true});
   if(!seed.passed){outcome={...seed,passed:false};}
   else{
    // DANA's official scenario allows time for the first order to become visible.
    if(clock()+2000>=c.end)outcome={status:null,code:null,passed:false};
    else {await new Promise(resolve=>setTimeout(resolve,2000));body.amount.value='10000.00';body.payOptionDetails[0].transAmount.value='10000.00';outcome=await attempt(body,expected);}
   }
  }else outcome=await attempt(body,expected);
  const {status,code,passed}=outcome;
  const state=passed?'passed':'review';const done=await db.prepare(`UPDATE ${cases} SET state=?,http_status=?,response_code=? WHERE seq=? AND run_id=? AND state='claimed'`).bind(state,status,code,i+1,c.run).run();
  const confirmed=await db.prepare(`SELECT * FROM ${cases} WHERE seq=? AND run_id=?`).bind(i+1,c.run).first();
  if(!wroteOne(done)||confirmed?.state!==state||confirmed?.http_status!==status||confirmed?.response_code!==code||!passed)break;
 }
 const count=await db.prepare(`SELECT count(*) n FROM ${cases} WHERE run_id=? AND state='passed'`).bind(c.run).first();
 const state=count?.n===5?'complete':'review';
 const finalized=await db.prepare(`UPDATE ${runs} SET state=? WHERE slot=1 AND run_id=? AND state='claimed'`).bind(state,c.run).run();
 return wroteOne(finalized)&&(await read())?.state===state?state:'review';
}
export default {fetch(){return new Response('Not found',{status:404,headers:{'cache-control':'no-store'}});},async scheduled(controller,env){controller.noRetry();try{await run(env);}catch{/* immutable claim retained; never log exceptions or retry */}}};
