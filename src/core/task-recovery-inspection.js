// Internal composition only. No HTTP route, writes, retry or settlement authority.
// Dependencies must be server-owned; never accept these hooks from a request.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});
const active=new Set(['queued','in_progress']);
const terminal=new Set(['completed','cancelled','failed','incomplete']);

export function createRecoveryInspection(env,{authenticateSession,readSnapshot,createReader,normalizeUsage}={}){
 if(![authenticateSession,readSnapshot,createReader,normalizeUsage].every(x=>typeof x==='function'))throw Error('recovery_inspection_config_required');
 return Object.freeze({async inspectStoppingProvider(session,target){
  const scope=Object.freeze({userId:session?.id,workspaceId:target?.workspaceId,taskId:target?.taskId});
  const expectedRevision=target?.expectedRevision,projectRef=env?.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID,key=env?.BOR_CORE_OPENAI_RECOVERY_READ_KEY;
  const enabled=()=>env?.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='true'&&env.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID===projectRef&&env.BOR_CORE_OPENAI_RECOVERY_READ_KEY===key;
  if(!enabled()||!/^proj_[A-Za-z0-9_-]{1,123}$/.test(projectRef??'')||typeof key!=='string'||!/^[!-~]{1,512}$/.test(key)||!Object.values(scope).every(id)||!Number.isSafeInteger(expectedRevision)||expectedRevision<2||expectedRevision>512)return unavailable();
  const authTarget=Object.freeze({...scope,expectedRevision});
  const options=Object.freeze({expectedRevision,projectRef});
  let denied=false,initial;
  const deny=()=>{denied=true;return false;};
  const authorized=async()=>{
   if(denied||!enabled())return deny();
   try{if(await authenticateSession(authTarget)===true&&enabled())return true;}catch{}
   return deny();
  };
  const read=async()=>{
   if(!await authorized())return null;
   const snapshot=await readSnapshot(scope,options);
   if(!enabled()||!snapshot||snapshot.authorization!=='not_granted'||snapshot.revision!==expectedRevision||!hex(snapshot.snapshotDigest)||!Object.keys(scope).every(k=>snapshot.scope?.[k]===scope[k])||snapshot.expectedDispatch?.projectRef!==projectRef){deny();return null;}
   return snapshot;
  };
  const same=async()=>{
   const next=await read();
   return next?.snapshotDigest===initial.snapshotDigest&&enabled()&&!denied?true:deny();
  };
  try{
   initial=await read();if(!initial)return unavailable();
   // The snapshot reader returns frozen server-owned evidence; pin primitives
   // before any asynchronous transport or session revalidation.
   const {modelId}=initial;
   const {responseId,correlation,inputBound,outputBound}=initial.expectedDispatch;
   if(!id(modelId)||typeof responseId!=='string'||!/^resp_[A-Za-z0-9_-]{1,250}$/.test(responseId)||!hex(correlation)||!Number.isSafeInteger(inputBound)||inputBound<1||!Number.isSafeInteger(outputBound)||outputBound<0)return unavailable();
   const authorizeLookup=async candidate=>{
    if(candidate?.projectRef!==projectRef||candidate?.responseId!==responseId)return deny();
    return same();
   };
   const readProvider=createReader({authorizeLookup});
   const raw=await readProvider(Object.freeze({projectRef,responseId}));
   if(denied||!enabled()||!raw||raw.object!=='response'||raw.id!==responseId||raw.model!==modelId||raw.metadata?.bor_dispatch_correlation!==correlation||Object.hasOwn(raw.metadata,'bor_context_digest'))return unavailable();
   // Copy the narrow evidence fields before the last asynchronous snapshot.
   const providerStatus=raw.status;
   const usage=normalizeUsage({id:responseId,model:modelId,usage:{prompt_tokens:raw.usage?.input_tokens,completion_tokens:raw.usage?.output_tokens,total_tokens:raw.usage?.total_tokens}},modelId);
   if(!await same())return unavailable();
   const result=(status,details={})=>Object.freeze({status,...details,budget:'held',authorization:'not_granted'});
   if(active.has(providerStatus))return result('provider_active',{providerStatus});
   if(!terminal.has(providerStatus))return unavailable();
   if(!usage||usage.inputTokens>inputBound||usage.outputTokens>outputBound)return result('terminal_usage_unverified',{providerStatus});
   return result('terminal_usage_observed',{providerStatus,usage:Object.freeze({inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,totalTokens:usage.totalTokens})});
  }catch{return unavailable();}
 }});
}
