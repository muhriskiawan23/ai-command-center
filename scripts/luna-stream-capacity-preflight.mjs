import {pathToFileURL} from "node:url";
import {readLunaCompletionStream} from "../src/luna-completion-stream.js";
import {normalizeTextUsageReceipt} from "../src/provider-usage-receipt.js";
const MODEL="gpt-6-luna",LIMITS=[8192,16384],CAP_MICRO_USD=20_000;
const messages=[{role:"user",content:"Synthetic output capacity test. Write consecutive positive integers in ascending order separated by spaces, starting at 1. Keep generating until your output budget is exhausted. No preamble, conclusion or commentary."}];
export async function runCapacityPreflight({apiKey,fetcher=fetch,signal}={}){
  if(typeof apiKey!=="string"||!apiKey.trim())throw Error("staging credential required");
  const inputBound=new TextEncoder().encode(JSON.stringify(messages)).length+8192;
  const reserved=Math.ceil(LIMITS.reduce((sum,n)=>sum+inputBound*0.1+n*0.5,0));
  if(reserved>CAP_MICRO_USD)throw Error("preflight budget exceeded");
  const outcomes=[];
  for(const cap of LIMITS){
    signal?.throwIfAborted();
    const timeout=AbortSignal.timeout(240_000);
    const combined=signal?AbortSignal.any([signal,timeout]):timeout;
    const start=Date.now();let first=null,chunks=0;
    const response=await fetcher("https://api.openai.com/v1/chat/completions",{
      method:"POST",redirect:"error",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json"},
      body:JSON.stringify({model:MODEL,messages,store:false,reasoning_effort:"none",max_completion_tokens:cap,stream:true,stream_options:{include_usage:true}}),
      signal:combined
    });
    if(!response.ok)throw Error("provider HTTP "+response.status);
    const result=await readLunaCompletionStream(response,{signal:combined,maxBytes:16_000_000,maxTextChars:160_000,onDelta(){chunks++;if(first===null)first=Date.now()-start;}});
    const usage=normalizeTextUsageReceipt(result,MODEL);
    if(!usage||usage.inputTokens>inputBound||usage.outputTokens>cap)throw Error("missing or out-of-bounds usage receipt");
    const text=result.choices[0].message.content;
    // A successful HTTP response alone is not evidence of reaching the cap.
    const verified=usage.outputTokens===cap&&result.choices[0].finish_reason==="length"&&chunks>1&&text.length>=cap;
    outcomes.push({requestedOutputTokens:cap,actualOutputTokens:usage.outputTokens,finishReason:result.choices[0].finish_reason,firstDeltaMs:first,totalMs:Date.now()-start,deltaCount:chunks,visibleCharacters:text.length,verified});
    if(!verified)break;
  }
  return {reservedUpperBoundMicroUsd:reserved,budgetMicroUsd:CAP_MICRO_USD,complete:outcomes.length===LIMITS.length&&outcomes.every(x=>x.verified),outcomes};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==3||process.argv[2]!=="--confirm-isolated-luna-capacity-test"){
    console.error("Explicit isolated benchmark confirmation required; no provider request made.");
    process.exitCode=2;
  }else{
    try{
      const result=await runCapacityPreflight({apiKey:process.env.BOR_STAGING_LUNA_API_KEY});
      console.log(JSON.stringify(result,null,2));
      if(!result.complete)process.exitCode=1;
    }catch{
      // Never print provider bodies, credentials, response text, or stack traces.
      console.error("Isolated capacity benchmark failed; no automatic retry.");
      process.exitCode=1;
    }
  }
}
