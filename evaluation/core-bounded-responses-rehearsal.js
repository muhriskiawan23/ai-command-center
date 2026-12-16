// Offline bounded Responses transport rehearsal. No default network transport.
// Invoke only from existing createD1AgentRun external claim boundary.
// Exact input counting and approved all-in standard-text tariff are mandatory.
import {createHash} from 'node:crypto';
import {agentMeteredAcceptanceDigest} from './core-d1-agent-metered.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(x);
const fail=()=>{throw Error('bounded_responses_denied')};
export function createBoundedResponsesRehearsal({rehearsal,projectRef,modelId,rateVersion,countInput,send,clock=Date.now}={}){
 if(rehearsal!==true||!id(projectRef)||!id(modelId)||!id(rateVersion)||typeof countInput!=='function'||typeof send!=='function'||typeof clock!=='function')fail();
 return async function invoke(request){
  const b=request?.budget,now=clock();
  if(typeof request?.recheckBeforeSend!=='function'||!b||b.modelId!==modelId||b.rateVersion!==rateVersion||!hex(request.proposalDigest)||
   typeof request.receiptRef!=='string'||request.idempotencyKey!==request.receiptRef||
   typeof request.actionBytes!=='string'||!request.actionBytes.trim()||Buffer.byteLength(request.actionBytes)>4096||
   !Number.isSafeInteger(b.inputBound)||b.inputBound<1||!Number.isSafeInteger(b.outputBound)||b.outputBound<1||
   !Number.isSafeInteger(b.reservedMicroUsd)||b.reservedMicroUsd<1||
   !Number.isSafeInteger(request.deadlineAt)||!Number.isSafeInteger(now)||now>=request.deadlineAt||
   new Date(now).toISOString().slice(0,10)!==b.day)fail();
  const correlation=createHash('sha256').update(JSON.stringify(['bor-agent-responses-v1',request.proposalDigest,request.receiptRef,b.operationKey,b.pricingDigest])).digest('hex');
  const body={model:modelId,input:[{role:'user',content:[{type:'input_text',text:request.actionBytes}]}],
   tools:[],max_output_tokens:b.outputBound,service_tier:'default',truncation:'disabled',store:true,stream:false,
   metadata:{bor_dispatch_correlation:correlation}};
  const serialized=JSON.stringify(body),requestDigest=createHash('sha256').update(serialized).digest('hex');
  // Count proof must be for the exact serialized request; no approximate character count.
  const proof=await countInput(Object.freeze({projectRef,modelId,requestDigest,serialized}));
  if(proof?.verified!==true||proof.requestDigest!==requestDigest||proof.modelId!==modelId||
   !Number.isSafeInteger(proof.inputTokens)||proof.inputTokens<1||proof.inputTokens>b.inputBound)fail();
  if(await request.recheckBeforeSend()!==true)fail();
  const at=clock();
  if(!Number.isSafeInteger(at)||at<now||at>=request.deadlineAt||new Date(at).toISOString().slice(0,10)!==b.day)fail();
  // No retry, fallback, tools or second model request. Injected transport is fixture-only.
  const raw=await send(Object.freeze({projectRef,serialized,requestDigest,correlation}));
  if(raw?.object!=='response'||typeof raw.id!=='string'||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(raw.id)||
   raw.model!==modelId||raw.service_tier!=='default'||raw.metadata?.bor_dispatch_correlation!==correlation)
   throw Error('bounded_responses_acceptance_unconfirmed');
  return Object.freeze({accepted:true,receiptRef:request.receiptRef,providerRequestId:raw.id,
   acceptanceDigest:agentMeteredAcceptanceDigest(request.proposalDigest,request.receiptRef,modelId,raw.id),responsePin:Object.freeze({projectRef,modelId,responseId:raw.id,correlation,requestDigest})});
 };
}
