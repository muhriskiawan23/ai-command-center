// Server-only bounded Responses transport. No public route or implicit authorization.
import {readBoundedResponseText} from '../http.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const int=(x,max)=>Number.isSafeInteger(x)&&x>=1&&x<=max;
const bytes=x=>new TextEncoder().encode(x).length;
const digest=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x))),b=>b.toString(16).padStart(2,'0')).join('');
const fail=()=>{throw Error('bounded_agent_transport_denied')};
const statuses=new Set(['queued','in_progress','completed','failed','cancelled','incomplete']);
export function createBoundedAgentTransport(env,{fetchImpl=fetch,authorizeCount,claimDispatch,clock=Date.now}={}){
 const key=env?.BOR_OPENAI_AGENTS_API_KEY,project=env?.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT,model=env?.BOR_OPENAI_BOUNDED_RESPONSES_MODEL;
 const enabled=()=>env?.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.BOR_OPENAI_AGENTS_API_KEY===key&&env.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT===project&&env.BOR_OPENAI_BOUNDED_RESPONSES_MODEL===model;
 if(!enabled()||typeof key!=='string'||!key.trim()||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(project??'')||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(model??'')||typeof authorizeCount!=='function'||typeof claimDispatch!=='function'||typeof fetchImpl!=='function'||typeof clock!=='function')fail();
 const request=async(path,body,limit,timeout)=>{
  try{
   const r=await fetchImpl('https://api.openai.com/v1/responses'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),headers:{Authorization:'Bearer '+key,'OpenAI-Project':project,'Content-Type':'application/json',Accept:'application/json'},body});
   const length=r.headers.get('content-length');
   if(r.status!==200||r.redirected||r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))){await r.body?.cancel().catch(()=>{});fail();}
   return JSON.parse(await readBoundedResponseText(r,limit));
  }catch{fail();}
 };
 return Object.freeze({async start({input,operationKey,inputBound,outputBound,deadlineAt,pricingDigest}={}){
  const started=clock();
  if(!enabled()||typeof input!=='string'||!input.trim()||bytes(input)>4096||!hex(operationKey)||!hex(pricingDigest)||!int(inputBound,16384)||!int(outputBound,4096)||!Number.isSafeInteger(started)||!Number.isSafeInteger(deadlineAt)||deadlineAt<=started||deadlineAt-started>60000)fail();
  const correlation=await digest(JSON.stringify(['bor-bounded-agent-v1',project,model,operationKey,pricingDigest]));
  const body={model,input:[{role:'user',content:[{type:'input_text',text:input}]}],tools:[],max_output_tokens:outputBound,service_tier:'default',truncation:'disabled',store:true,stream:false,metadata:{bor_dispatch_correlation:correlation}};
  const serialized=JSON.stringify(body),requestDigest=await digest(serialized);
  const scope=Object.freeze({project,model,operationKey,pricingDigest,requestDigest,inputBound,outputBound,deadlineAt,correlation});
  const current=()=>enabled()&&Number.isSafeInteger(clock())&&clock()>=started&&clock()<deadlineAt;
  if(!current()||await authorizeCount(scope)!==true||!current())fail();
  const proof=await request('/input_tokens',JSON.stringify({model,input:body.input,tools:[],truncation:'disabled'}),4096,5000);
  if(proof?.object!=='response.input_tokens'||!int(proof.input_tokens,inputBound)||!current())fail();
  // Must atomically claim the exact request digest against a durable, owner-bound
  // credit hold. A timeout/unknown result must retain the hold; never retry here.
  if(await claimDispatch(Object.freeze({...scope,inputTokens:proof.input_tokens}))!==true||!current())fail();
  const row=await request('',serialized,131072,15000);
  if(row?.object!=='response'||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(row.id??'')||row.model!==model||row.service_tier!=='default'||!statuses.has(row.status)||row.metadata?.bor_dispatch_correlation!==correlation)fail();
  // Acceptance only, not settlement or task success.
  return Object.freeze({responseId:row.id,status:row.status,project,model,correlation,requestDigest,inputTokens:proof.input_tokens});
 }});
}
