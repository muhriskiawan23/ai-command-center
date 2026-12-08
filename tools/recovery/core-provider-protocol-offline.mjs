// Validation-only transport adapter for the existing provider protocols.
// Explicit injected transport only. No default fetch, env secrets, live route,
// real tariff, commercial activation or authority to dispatch actual requests.
import {readBoundedResponseText} from '../../src/http.js';
const endpoint='https://api.openai.com/v1/chat/completions';
const maxResponse=65536;
const validModel=x=>typeof x==='string'&&/^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,127}$/.test(x);
const validBound=x=>Number.isSafeInteger(x)&&x>=1&&x<=1000000;
const encoder=new TextEncoder();
function requestMessages(prompt,inputs){
 if(typeof prompt!=='string'||!prompt.trim()||!Array.isArray(inputs)||inputs.length>64)throw Error('invalid fixture input');
 const message=JSON.stringify({prompt,dependencies:inputs.map(i=>{
  if(typeof i?.payload?.content!=='string'||typeof i?.stepId!=='string')throw Error('invalid fixture dependency');
  return {stepId:i.stepId,content:i.payload.content};
 })});
 return [{role:'user',content:message}];
}
function responseArtifact(text){
 if(typeof text!=='string'||!text.trim()||encoder.encode(JSON.stringify({kind:'fixture',content:text})).length>4096)return null;
 return Object.freeze({kind:'fixture',content:text});
}
// GPT-OSS supports Chat Completions-shaped responses as well as legacy
// Workers AI response strings. Only publish unambiguous final assistant text;
// reasoning, tool calls, partial completions and multi-choice output are not
// an artifact. Receipt measurement is independent of artifact availability.
export function extractWorkersTextArtifact(receipt,expectedModel){
 if(!receipt||typeof receipt!=='object'||Array.isArray(receipt)||
    (receipt.model!==undefined&&receipt.model!==expectedModel))return null;
 if(receipt.tool_calls!==undefined&&(!Array.isArray(receipt.tool_calls)||receipt.tool_calls.length))return null;
 if(receipt.choices===undefined){
  return responseArtifact(receipt.response);
 }
 if(!Array.isArray(receipt.choices)||receipt.choices.length!==1)return null;
 const choice=receipt.choices[0],message=choice?.message;
 if(choice?.finish_reason!=='stop'||message?.role!=='assistant'||
    (message.tool_calls!==undefined&&(!Array.isArray(message.tool_calls)||message.tool_calls.length))||
    message.function_call!=null||message.refusal!=null)return null;
 const artifact=responseArtifact(message.content);
 if(!artifact)return null;
 if(receipt.response!==undefined&&receipt.response!==artifact.content)return null;
 return artifact;
}
export function createTextProtocolFixtureAdapter({key,action,provider,tariff,prompt,transport,tokenUpperBound}={}){
 if(!['openai-chat-completions','cloudflare-workers-ai'].includes(provider)||typeof transport!=='function'||
 typeof tokenUpperBound!=='function'||!validModel(tariff?.modelId)||!validBound(tariff.maxInputTokens)||!validBound(tariff.maxOutputTokens)||
 tariff.maxToolCredits!==0||typeof prompt!=='string'||encoder.encode(prompt).length>8192)throw TypeError('invalid protocol fixture adapter');
 const pinned=Object.freeze({...tariff});
 const invoke=async({bounds,inputs})=>{
  if(bounds?.modelId!==pinned.modelId||bounds.maxInputTokens!==pinned.maxInputTokens||bounds.maxOutputTokens!==pinned.maxOutputTokens)
   throw Error('protocol bounds mismatch');
  const messages=requestMessages(prompt,inputs);
  // Independent fixture tokenizer contract; real model-specific context bound
  // and tariff must be independently approved before any live use.
  const estimated=tokenUpperBound(pinned.modelId,messages);
  if(!validBound(estimated)||estimated>bounds.maxInputTokens||encoder.encode(JSON.stringify(messages)).length>32768)
   throw Error('protocol input ceiling');
  const signal=AbortSignal.timeout(15000);
  if(provider==='openai-chat-completions'){
   const body=JSON.stringify({model:pinned.modelId,messages,store:false,stream:false,max_completion_tokens:bounds.maxOutputTokens});
   const r=await transport(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body,signal});
   if(!r?.ok||r.redirected||!/^application\/json(?:\s*;|\s*$)/i.test(r.headers?.get('content-type')??''))throw Error('protocol response unavailable');
   const raw=await readBoundedResponseText(r,maxResponse);
   if(raw===null)throw Error('protocol response too large');
   const receipt=JSON.parse(raw);
   const choice=receipt?.choices?.[0];
   const artifact=choice?.message?.tool_calls?.length?null:responseArtifact(choice?.message?.content);
   return {receipt,artifact};
  }
  const receipt=await transport(pinned.modelId,{messages,stream:false,max_tokens:bounds.maxOutputTokens},{signal});
  const artifact=extractWorkersTextArtifact(receipt,pinned.modelId);
  return {receipt,artifact};
 };
 return Object.freeze({key,action,provider,modality:'text',tariff:pinned,invoke});
}
