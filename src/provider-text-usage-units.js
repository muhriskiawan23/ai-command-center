// Shared pure provider usage boundary. No pricing, network, or authorization.
const MAX_TOKENS=1_000_000_000;
const tokenCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_TOKENS;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
// Text-only rates cannot account for explicitly reported audio/image/video/speech.
// Zero-valued details are permitted; absent details do not attest provider costs.
export function validateTextUsageUnits(usage){
 if(!object(usage))return null;
 const {prompt_tokens:inputTokens,completion_tokens:outputTokens,total_tokens:totalTokens}=usage;
 if(![inputTokens,outputTokens,totalTokens].every(tokenCount)||totalTokens===0||inputTokens+outputTokens!==totalTokens)return null;
 for(const part of [usage,usage.prompt_tokens_details,usage.completion_tokens_details]){
  if(part===undefined||part===null)continue;
  if(!object(part))return null;
  for(const [key,value] of Object.entries(part)){
   if(/(?:audio|image|video|speech)[_-](?:tokens|units)$/i.test(key)&&value!==undefined&&value!==null&&value!==0)return null;
  }
 }
 return Object.freeze({inputTokens,outputTokens,totalTokens});
}
