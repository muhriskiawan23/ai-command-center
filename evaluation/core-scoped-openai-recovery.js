// Offline composition for the generic recovery inspector; not a public route.
import {createOpenAIResponseEvidence} from './core-openai-response-evidence.js';
import {createOpenAIRecoveryReader} from '../src/core/openai-recovery-reader.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const responseId=x=>typeof x==='string'&&/^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const fields=['userId','workspaceId','taskId','stepId','runId','operationKey','bindingDigest','pricingDigest','modelId'];
const dispatchFields=['projectRef','responseId','correlation','inputBound','outputBound'];
const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});

export function createScopedOpenAIRecoveryEvidence(env,{authenticateScope,readDispatchReceipt,fetchImpl}={}){
 if(typeof authenticateScope!=='function'||typeof readDispatchReceipt!=='function')throw Error('recovery_scope_config_required');
 return Object.freeze({async inspect(input){
  const scope=Object.freeze({userId:input?.scope?.userId,workspaceId:input?.scope?.workspaceId,taskId:input?.scope?.taskId});
  const binding=Object.freeze({...scope,stepId:input?.stepId,runId:input?.runId,operationKey:input?.operationKey,bindingDigest:input?.bindingDigest,pricingDigest:input?.pricingDigest,modelId:input?.modelId});
  const expected=Object.freeze(Object.fromEntries(dispatchFields.map(k=>[k,input?.expectedDispatch?.[k]])));
  const projectRef=expected.projectRef;
  const enabled=()=>env?.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='true'&&env.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID===projectRef;
  if(!enabled()||![scope.userId,scope.workspaceId,scope.taskId,binding.stepId,binding.runId,binding.modelId].every(id)||
    !/^task-budget:[a-f0-9]{64}$/.test(binding.operationKey??'')||![binding.bindingDigest,binding.pricingDigest,expected.correlation].every(hex)||
    !id(projectRef)||!responseId(expected.responseId)||!Number.isSafeInteger(expected.inputBound)||expected.inputBound<1||!Number.isSafeInteger(expected.outputBound)||expected.outputBound<0)return unavailable();
  try{
   // Every lookup reauthenticates and projects the same server-owned receipt.
   // A per-inspection closure prevents concurrent tasks sharing authority.
   const readExact=async candidate=>{
    if(!enabled()||!fields.every(k=>candidate?.[k]===binding[k])||await authenticateScope(scope)!==true||!enabled())return null;
    const row=await readDispatchReceipt(binding);
    if(row?.provider!=='openai'||!fields.every(k=>row[k]===binding[k])||!dispatchFields.every(k=>row[k]===expected[k]))return null;
    const fixed=Object.freeze({...binding,provider:'openai',...expected});
    return await authenticateScope(scope)===true&&enabled()?fixed:null;
   };
   const readResponse=createOpenAIRecoveryReader(env,{fetchImpl,authorizeLookup:async target=>target.projectRef===projectRef&&target.responseId===expected.responseId&&Boolean(await readExact(binding))});
   const evidence=createOpenAIResponseEvidence({projectRef,readDispatchReceipt:readExact,readResponse});
   const result=await evidence.inspect({...binding,scope,expectedDispatch:expected});
   return await authenticateScope(scope)===true&&enabled()?result:unavailable();
  }catch{return unavailable();}
 }});
}
