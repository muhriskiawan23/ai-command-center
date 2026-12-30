// Accept only a trusted, non-streaming native Workers AI response from the call
// above. The model is bound by the server-selected binding argument; the
// provider-issued request ID and measured token usage must be present.
import {inspectTextUsageUnits} from './provider-text-usage-units.js';

const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_.:-]{1,255}$/.test(id);
const idState=id=>id==null?'missing':validId(id)?'valid':'invalid';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
// Native binding contract probe (2026-12-30, run 52764196224) returned
// this exact serving-model ID for the catalog model below. The requested
// catalog model remains the billing identity. Do not accept other aliases.
const modelState=(reported,requested)=>reported===undefined?'missing':
 reported===requested?'matches':
 requested==='@cf/meta/llama-3.3-70b-instruct-fp8-fast'&&reported==='@cf/meta/llama-3.3-70b-instruct-sd'?'verified_serving_alias':'mismatch';

// Only fixed codes, HTTP status and numeric token metadata. Never emit the
// raw body, request ID, model string, prompt, answer, or caught exception.
function describe(result,header,model){
 const id=result?.id??header;
 const usage=inspectTextUsageUnits(result?.usage);
 return {
  requestId:idState(id),
  bodyRequestId:idState(result?.id),
  headerRequestId:idState(header),
  model:modelState(result?.model,model),
  usage:usage.reason??'valid',
  promptTokens:count(result?.usage?.prompt_tokens),
  completionTokens:count(result?.usage?.completion_tokens),
  totalTokens:count(result?.usage?.total_tokens),
  responseText:typeof result?.response!=='string'?'missing_or_non_string':result.response.trim()?'present':'empty',
 };
}
function reject(reason,httpStatus=null,metadata={}){
 console.warn('DOKU_WORKERS_METERED_RESPONSE_REJECTED',{reason,httpStatus,...metadata});
 throw Error('provider_reconciliation_required');
}
export async function readWorkersMeteredResponse(raw, model){
 if(!(raw instanceof Response)){
  // Shape diagnostics are not an authenticated receipt and cannot authorize debit.
  const result=raw?.result&&raw.success===true?raw.result:raw;
  reject('not_native_response',null,describe(result,null,model));
 }
 if(!raw.ok)reject('http_not_ok',raw.status);
 if(!raw.headers.get('content-type')?.includes('application/json'))reject('content_type_not_json',raw.status);
 let data;
 try{data=await raw.json();}catch{reject('invalid_json',raw.status);}
 const result=data?.result&&data.success===true?data.result:data;
 const header=raw.headers.get('cf-ai-req-id');
 const id=result?.id??header;
 const metadata=describe(result,header,model);
 const reasons=[];
 if(!validId(id))reasons.push(metadata.requestId==='missing'?'request_id_missing':'request_id_invalid');
 if(metadata.model==='mismatch')reasons.push('model_mismatch');
 if(metadata.usage!=='valid')reasons.push(metadata.usage);
 if(metadata.responseText!=='present')reasons.push(metadata.responseText==='empty'?'response_text_empty':'response_text_missing_or_non_string');
 if(reasons.length)reject(reasons[0],raw.status,{...metadata,reasons});
 return {...result,id,model};
}
