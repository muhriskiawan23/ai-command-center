// Offline-only wire contract. Explicit injected fetch; never install a live
// credential or production transport here. Counting is not dispatch permission.
import {createHash} from 'node:crypto';
import {readBoundedResponseText} from '../src/http.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sameKeys=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fail=()=>{throw Error('bounded_responses_count_unverified')};
// Shared shape validation prevents count/send contract drift.
export function validateSyntheticResponsesRequest(q,{projectRef,modelId}={}){
  if(q?.projectRef!==projectRef||q.modelId!==modelId||!hex(q.requestDigest)||
   typeof q.serialized!=='string'||Buffer.byteLength(q.serialized)>32768||
   createHash('sha256').update(q.serialized).digest('hex')!==q.requestDigest)fail();
  let b;try{b=JSON.parse(q.serialized)}catch{fail();}
  if(!sameKeys(b,['model','input','tools','max_output_tokens','service_tier','truncation','store','stream','metadata'])||
   b.model!==modelId||!Array.isArray(b.input)||b.input.length!==1||
   !sameKeys(b.input[0],['role','content'])||b.input[0].role!=='user'||!Array.isArray(b.input[0].content)||b.input[0].content.length!==1||
   !sameKeys(b.input[0].content[0],['type','text'])||b.input[0].content[0].type!=='input_text'||
   typeof b.input[0].content[0].text!=='string'||!b.input[0].content[0].text.trim()||Buffer.byteLength(b.input[0].content[0].text)>4096||
   !Array.isArray(b.tools)||b.tools.length!==0||!Number.isSafeInteger(b.max_output_tokens)||b.max_output_tokens<1||
   b.service_tier!=='default'||b.truncation!=='disabled'||b.store!==true||b.stream!==false||
   !sameKeys(b.metadata,['bor_dispatch_correlation'])||!hex(b.metadata.bor_dispatch_correlation))fail();
 return b;
}
export function createSyntheticResponsesCountReader({rehearsal,projectRef,modelId,fetchImpl}={}){
 if(rehearsal!==true||typeof projectRef!=='string'||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(projectRef)||
 typeof modelId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(modelId)||typeof fetchImpl!=='function')fail();
 return async function countInput(q){
  const b=validateSyntheticResponsesRequest(q,{projectRef,modelId});
  const digest=q.requestDigest;
  // The count endpoint deliberately excludes generation-only parameters.
  const body=JSON.stringify({model:b.model,input:b.input,tools:b.tools,truncation:b.truncation});
  try{
   const response=await fetchImpl('https://api.openai.com/v1/responses/input_tokens',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{'Content-Type':'application/json','OpenAI-Project':projectRef},body});
   if(response.status!==200||response.redirected||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'){
     await response.body?.cancel().catch(()=>{});fail();
   }
   const raw=await readBoundedResponseText(response,4096);
   const data=JSON.parse(raw);
   if(data?.object!=='response.input_tokens'||!Number.isSafeInteger(data.input_tokens)||data.input_tokens<1)fail();
   return Object.freeze({verified:true,requestDigest:digest,modelId,inputTokens:data.input_tokens});
  }catch{fail();}
 };
}
