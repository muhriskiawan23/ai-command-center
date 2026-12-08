// Shared pure provider usage boundary. No pricing, network, or authorization.
const MAX_TOKENS=1_000_000_000;
const tokenCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_TOKENS;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
export function inspectTextUsageUnits(usage){
 const fail=reason=>({units:null,reason});
 if(!object(usage))return fail('missing_authenticated_provider_usage');
 // Reject unpriced modalities before inspecting the text token pair.
 for(const part of [usage,usage.prompt_tokens_details,usage.completion_tokens_details]){
  if(part===undefined||part===null)continue;
  if(!object(part))return fail('invalid_provider_text_usage');
  for(const [key,value] of Object.entries(part)){
   if(/(?:audio|image|video|speech)[_-](?:tokens|units)$/i.test(key)&&value!==undefined&&value!==null&&value!==0)
    return fail('unpriced_modality_must_reconcile');
  }
 }
 const {prompt_tokens:inputTokens,completion_tokens:outputTokens,total_tokens:totalTokens}=usage;
 if(![inputTokens,outputTokens,totalTokens].every(tokenCount))return fail('invalid_provider_text_usage');
 if(inputTokens+outputTokens!==totalTokens)return fail('provider_total_tokens_mismatch');
 if(totalTokens===0)return fail('provider_zero_usage_requires_reconciliation');
 return {units:Object.freeze({inputTokens,outputTokens,totalTokens}),reason:null};
}
export function validateTextUsageUnits(usage){return inspectTextUsageUnits(usage).units;}
