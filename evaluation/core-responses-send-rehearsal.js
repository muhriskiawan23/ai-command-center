// Offline wire rehearsal: explicitly injected fetch, no credentials or default
// network transport. The caller must already hold the single-use D1 claim.
import {validateSyntheticResponsesRequest} from './core-responses-count-rehearsal.js';
import {readBoundedResponseText} from '../src/http.js';
const fail=()=>{throw Error('bounded_responses_transport_unconfirmed')};
const statuses=new Set(['queued','in_progress','completed','failed','cancelled','incomplete']);
export function createSyntheticResponsesSender({rehearsal,projectRef,modelId,fetchImpl}={}){
 if(rehearsal!==true||typeof projectRef!=='string'||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(projectRef)||
 typeof modelId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(modelId)||typeof fetchImpl!=='function')fail();
 return async function send(q){
  const b=validateSyntheticResponsesRequest({...q,modelId},{projectRef,modelId});
  if(q.correlation!==b.metadata.bor_dispatch_correlation)fail();
  const serialized=q.serialized,correlation=q.correlation;
  try{
   const response=await fetchImpl('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json','OpenAI-Project':projectRef,Accept:'application/json'},body:serialized});
   const length=response.headers.get('content-length');
   if(response.status!==200||response.redirected||
     response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||
     (length!==null&&(!/^\d+$/.test(length)||Number(length)>131072))){
     await response.body?.cancel().catch(()=>{});fail();
   }
   const raw=await readBoundedResponseText(response,131072);
   const value=JSON.parse(raw);
   if(value?.object!=='response'||typeof value.id!=='string'||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(value.id)||
     value.model!==modelId||value.service_tier!=='default'||!statuses.has(value.status)||
     value.metadata?.bor_dispatch_correlation!==correlation)fail();
   // Acceptance only; no output, provider error body, or billing claim escapes.
   return Object.freeze({object:'response',id:value.id,model:modelId,service_tier:'default',
     status:value.status,metadata:Object.freeze({bor_dispatch_correlation:correlation})});
  }catch{fail();}
 };
}
