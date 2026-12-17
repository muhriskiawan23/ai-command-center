// Connects the bounded OpenAI adapter to the existing Core external-action contract.
// No new ledger, public route, schema, retries or implicit permission. The caller
// must supply the already-authorized journal lifecycle and durable read guard.
import {createBoundedAgentTransport} from './openai-bounded-agent-transport.js';
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const denied=()=>{throw Error('core_openai_agent_not_admitted')};
export function createCoreOpenAIAgentAdapter(env,{action,adapterId,authorizeCount,authorizeRead,readPin,fetchImpl=fetch,clock=Date.now}={}){
 const responseProject=env?.BOR_OPENAI_BOUNDED_RESPONSES_PROJECT,model=env?.BOR_OPENAI_BOUNDED_RESPONSES_MODEL;
 if(typeof action!=='string'||!action.startsWith('agent.external.')||!id(action)||!id(adapterId)||typeof authorizeCount!=='function'||typeof authorizeRead!=='function'||typeof readPin!=='function'||typeof clock!=='function'||!/^proj_[A-Za-z0-9_-]{1,96}$/.test(responseProject??''))denied();
 const matches=r=>r?.action===action&&r.adapterId===adapterId&&[r.scope?.userId,r.scope?.workspaceId,r.scope?.taskId,r.runId].every(id)&&hex(r.proposalDigest)&&hex(r.bindingDigest)&&r.budget?.modelId===model&&hex(r.budget?.pricingDigest);
 const acceptance=(r,responseId)=>digest(['agent-metered-acceptance-v1',r.proposalDigest,r.receiptRef,'openai',model,responseId]);
 const pinFor=(r,p)=>({...p,operationKey:r.budget.operationKey,pricingDigest:r.budget.pricingDigest,proposalDigest:r.proposalDigest,receiptRef:r.receiptRef,inputBound:r.budget.inputBound,outputBound:r.budget.outputBound});
 async function observe(r,includeOutput=false){
  if(!matches(r)||!hex(r.acceptanceDigest))return null;
  try{
   const p=await readPin(r);
   if(!p||p.projectRef!==responseProject||p.modelId!==model||p.acceptanceDigest!==r.acceptanceDigest||await acceptance(r,p.responseId)!==r.acceptanceDigest)return null;
   const pin=pinFor(r,{project:p.projectRef,model:p.modelId,responseId:p.responseId,correlation:p.correlation,requestDigest:p.requestDigest});
   const transport=createBoundedAgentTransport(env,{fetchImpl,clock,authorizeCount:async()=>false,claimDispatch:async()=>false,authorizeRead:async scope=>{
    if(await authorizeRead(r,scope)!==true)return false;
    const current=await readPin(r);
    return !!current&&['projectRef','modelId','responseId','correlation','requestDigest','acceptanceDigest'].every(k=>current[k]===p[k]);
   }});
   const observed=await transport.inspect(pin,{includeOutput}),observedAt=clock();
   if(observed.status!=='completed'||!observed.usage||!Number.isSafeInteger(observedAt))return null;
   return {observed,observedAt};
  }catch{return null;}
 }
 return Object.freeze({action,adapterId,responseProject,
 async invoke(r){
  if(!matches(r)||r.idempotencyKey!==r.receiptRef||typeof r.recheckBeforeSend!=='function'||typeof r.actionBytes!=='string')denied();
  let used=false;
  const transport=createBoundedAgentTransport(env,{fetchImpl,clock,authorizeCount:scope=>authorizeCount(r,scope),claimDispatch:async()=>{
   if(used)return false;used=true;
   return await r.recheckBeforeSend()===true;
  }});
  const p=await transport.start({input:r.actionBytes,operationKey:r.budget.operationKey,pricingDigest:r.budget.pricingDigest,proposalDigest:r.proposalDigest,receiptRef:r.receiptRef,inputBound:r.budget.inputBound,outputBound:r.budget.outputBound,deadlineAt:Math.min(r.deadlineAt,clock()+60000)});
  return Object.freeze({accepted:true,receiptRef:r.receiptRef,providerRequestId:p.responseId,acceptanceDigest:await acceptance(r,p.responseId),responsePin:Object.freeze({projectRef:p.project,modelId:p.model,responseId:p.responseId,correlation:p.correlation,requestDigest:p.requestDigest})});
 },
 async verify(r){
  const proof=await observe(r);
  if(!proof)return null;
  const {observed,observedAt}=proof;
  return Object.freeze({verified:true,bindingDigest:r.bindingDigest,receiptRef:r.receiptRef,effectDigest:await digest(['bor-openai-completion-observation-v1',r.acceptanceDigest,observed.responseId,observed.usage]),observedAt});
 },
 async readResult(r){
  const proof=await observe(r,true);
  if(!proof?.observed.output)return null;
  return Object.freeze({responseId:proof.observed.responseId,output:proof.observed.output,usage:proof.observed.usage,settlementAuthorized:false});
 }
 });
}
