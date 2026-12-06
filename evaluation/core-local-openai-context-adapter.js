// Offline OpenAI request draft. Do not send this object to an API. The caller
// still needs a real dispatch gate, tokenization, policy and consent recheck.
import {createModelContextHandoff} from './core-model-context.js';
import {createOpenAIResponseEvidence} from './core-openai-response-evidence.js';
import {createContextUsageRecorder} from './core-context-transport-proof.js';
export function createLocalOpenAIContextAdapter(db,{projectRef,readDispatchReceipt,readResponse,simulateTransport,...contextConfig}={}){
 const policy=contextConfig.authorizeContext;
 if(typeof policy!=='function')throw Error('context_config_required');
 const handoff=createModelContextHandoff(db,{...contextConfig,authorizeContext:b=>b.projectRef===projectRef&&policy(b)===true});
 const evidence=createOpenAIResponseEvidence({projectRef,readDispatchReceipt,readResponse});
 const adapter={
  grant:handoff.grant,revoke:handoff.revoke,recordDispatchReadiness:handoff.recordDispatchReadiness,
  simulateDispatch:(session,target)=>handoff.simulateDispatch(session,target,simulateTransport),
  async prepare(session,target){
   const c=await handoff.prepare(session,target),b=c.binding;
   if(b.projectRef!==projectRef)throw Error('context_project_mismatch');
   // Source text is untrusted data, never developer/system instructions.
   return Object.freeze({status:'context_prepared',authorization:'not_granted',tokenBoundVerified:false,
    draft:Object.freeze({model:b.modelId,input:Object.freeze([Object.freeze({role:'user',content:Object.freeze([Object.freeze({type:'input_text',text:c.text})])})]),
     metadata:Object.freeze({bor_dispatch_correlation:b.correlation,bor_context_digest:c.contextDigest})})});
  },
  // Billing/recovery observation stays independent of revoked/expired consent.
  // Existing response evaluator checks the dispatch correlation and token bounds.
  inspectResponse: evidence.inspect,
  async inspectPreparedResponse(session,target){
   const fixedSession=Object.freeze({id:session?.id}),fixedTarget=Object.freeze({workspaceId:target?.workspaceId,taskId:target?.taskId,grantId:target?.grantId});
   const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});
   try{
    const initial=handoff.readPrepared(fixedSession,fixedTarget),b=initial.binding;
    if(b.projectRef!==projectRef)return unavailable();
    const receiptEvidence=createOpenAIResponseEvidence({projectRef,readDispatchReceipt:async binding=>{
     const row=await readDispatchReceipt(binding);
     return row?.projectRef===b.projectRef&&row.correlation===b.correlation&&row.inputBound===b.inputBound&&row.outputBound===b.outputBound?{...row}:null;
    },readResponse:async request=>{
     const raw=await readResponse(request);if(raw?.metadata?.bor_context_digest!==initial.contextDigest)return null;
     return {object:raw.object,id:raw.id,model:raw.model,status:raw.status,metadata:{bor_dispatch_correlation:raw.metadata.bor_dispatch_correlation},usage:{input_tokens:raw.usage?.input_tokens,output_tokens:raw.usage?.output_tokens,total_tokens:raw.usage?.total_tokens}};
    }});
    const result=await receiptEvidence.inspect({scope:b.scope,stepId:b.stepId,runId:b.runId,operationKey:b.operationKey,bindingDigest:b.dispatchBindingDigest,pricingDigest:b.pricingDigest,modelId:b.modelId});
    return JSON.stringify(handoff.readPrepared(fixedSession,fixedTarget))===JSON.stringify(initial)?result:unavailable();
   }catch{return unavailable();}
  }
 };
 adapter.recordPreparedUsage=createContextUsageRecorder(db,adapter.inspectPreparedResponse);
 return Object.freeze(adapter);
}
