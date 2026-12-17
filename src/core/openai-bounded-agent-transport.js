// Server-only bounded Responses transport. No public route or implicit authorization.
import {readBoundedResponseText} from '../http.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const operation=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const receipt=x=>typeof x==='string'&&/^external:[a-f0-9]{64}$/.test(x);
const int=(x,max)=>Number.isSafeInteger(x)&&x>=1&&x<=max;
const bytes=x=>new TextEncoder().encode(x).length;
const digest=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x))),b=>b.toString(16).padStart(2,'0')).join('');
const fail=()=>{throw Error('bounded_agent_transport_denied')};
const statuses=new Set(['queued','in_progress','completed','failed','cancelled','incomplete']);
export function createBoundedAgentTransport(env,{fetchImpl=fetch,authorizeCount,claimDispatch,authorizeRead,clock=Date.now}={}){
 const key=env?.BOR_OPENAI_AGENTS_API_KEY,project=env?.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT,model=env?.BOR_OPENAI_BOUNDED_RESPONSES_MODEL;
 const enabled=()=>env?.BOR_OPENAI_BOUNDED_RESPONSES_ENABLED==='true'&&env.BOR_OPENAI_AGENTS_API_KEY===key&&env.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT===project&&env.BOR_OPENAI_BOUNDED_RESPONSES_MODEL===model;
 if(!enabled()||typeof key!=='string'||!key.trim()||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(project??'')||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(model??'')||typeof authorizeCount!=='function'||typeof claimDispatch!=='function'||typeof fetchImpl!=='function'||typeof clock!=='function')fail();
 const request=async(path,body,limit,timeout,method='POST')=>{
  try{
   const r=await fetchImpl('https://api.openai.com/v1/responses'+path,{method,redirect:'error',signal:AbortSignal.timeout(timeout),headers:{Authorization:'Bearer '+key,'OpenAI-Project':project,'Content-Type':'application/json',Accept:'application/json'},body});
   const length=r.headers.get('content-length');
   if(r.status!==200||r.redirected||r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))){await r.body?.cancel().catch(()=>{});fail();}
   return JSON.parse(await readBoundedResponseText(r,limit));
  }catch{fail();}
 };
 return Object.freeze({async start({input,operationKey,inputBound,outputBound,deadlineAt,pricingDigest,proposalDigest,receiptRef}={}){
  const started=clock();
  if(!enabled()||typeof input!=='string'||!input.trim()||bytes(input)>4096||!operation(operationKey)||!hex(pricingDigest)||!hex(proposalDigest)||!receipt(receiptRef)||!int(inputBound,16384)||!int(outputBound,4096)||!Number.isSafeInteger(started)||!Number.isSafeInteger(deadlineAt)||deadlineAt<=started||deadlineAt-started>60000)fail();
  const correlation=await digest(JSON.stringify(['bor-agent-responses-v1',proposalDigest,receiptRef,operationKey,pricingDigest]));
  const body={model,input:[{role:'user',content:[{type:'input_text',text:input}]}],tools:[],max_output_tokens:outputBound,service_tier:'default',truncation:'disabled',store:true,stream:false,metadata:{bor_dispatch_correlation:correlation}};
  const serialized=JSON.stringify(body),requestDigest=await digest(serialized);
  const scope=Object.freeze({project,model,operationKey,pricingDigest,proposalDigest,receiptRef,requestDigest,inputBound,outputBound,deadlineAt,correlation});
  const current=()=>{const t=clock();return enabled()&&Number.isSafeInteger(t)&&t>=started&&t<deadlineAt;};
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
 },async inspect(pin,{includeOutput=false}={}){
  // Server-supplied durable owner/task pin, never an arbitrary client response ID.
  if(!enabled()||typeof authorizeRead!=='function'||!pin||pin.project!==project||pin.model!==model||
   !/^resp_[A-Za-z0-9_-]{1,250}$/.test(pin.responseId??'')||!hex(pin.correlation)||!hex(pin.requestDigest)||
   !operation(pin.operationKey)||!hex(pin.pricingDigest)||!hex(pin.proposalDigest)||!receipt(pin.receiptRef)||!int(pin.inputBound,16384)||!int(pin.outputBound,4096))fail();
  const scope=Object.freeze({responseId:pin.responseId,project,model,correlation:pin.correlation,requestDigest:pin.requestDigest,operationKey:pin.operationKey,pricingDigest:pin.pricingDigest,proposalDigest:pin.proposalDigest,receiptRef:pin.receiptRef,inputBound:pin.inputBound,outputBound:pin.outputBound});
  if(scope.correlation!==await digest(JSON.stringify(['bor-agent-responses-v1',scope.proposalDigest,scope.receiptRef,scope.operationKey,scope.pricingDigest]))||await authorizeRead(scope)!==true||!enabled())fail();
  const row=await request('/'+encodeURIComponent(scope.responseId),undefined,131072,5000,'GET');
  if(row?.object!=='response'||row.id!==scope.responseId||row.model!==model||row.service_tier!=='default'||!statuses.has(row.status)||row.metadata?.bor_dispatch_correlation!==scope.correlation||!Array.isArray(row.tools)||row.tools.length!==0||!Array.isArray(row.output)||row.output.some(x=>!['message','reasoning'].includes(x?.type)))fail();
  let usage=null;
  if(row.status==='completed'){
   const u=row.usage;
   if(!int(u?.input_tokens,scope.inputBound)||!Number.isSafeInteger(u?.output_tokens)||u.output_tokens<0||u.output_tokens>scope.outputBound||u.total_tokens!==u.input_tokens+u.output_tokens)fail();
   usage=Object.freeze({inputTokens:u.input_tokens,outputTokens:u.output_tokens,totalTokens:u.total_tokens});
  }
  let output;
  if(includeOutput===true&&row.status==='completed'){
   const parts=[];let size=0;
   for(const item of row.output){
    if(item.type==='reasoning')continue;
    if(item.role!=='assistant'||item.status!=='completed'||!Array.isArray(item.content))fail();
    for(const part of item.content){
     const value=part?.type==='output_text'?part.text:part?.type==='refusal'?part.refusal:null;
     if(typeof value!=='string'||(size+=bytes(value))>32768||parts.length>=128)fail();
     parts.push(Object.freeze({type:part.type,text:value}));
    }
   }
   if(parts.length===0)fail();
   output=Object.freeze(parts);
  }
  if(await authorizeRead(scope)!==true||!enabled())fail();
  // Observation only. Actual settlement and release remain with BOR Core.
  return Object.freeze({responseId:row.id,status:row.status,usage,...(output?{output}:{}),settlementAuthorized:false});
 }});
}
