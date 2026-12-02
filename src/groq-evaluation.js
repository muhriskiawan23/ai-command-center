import {usageDay} from "./daily-limits.js";

export const GROQ_MODELS=Object.freeze({standard:"openai/gpt-oss-20b",reasoning:"openai/gpt-oss-120b"});
const endpoint="https://api.groq.com/openai/v1/chat/completions";
const limits=Object.freeze({requests:1000,tokens:200000,rpm:30,tpm:8000});
function cap(value,max){
  if(typeof value!=="string"||!/^\d+$/.test(value))return null;
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>0&&n<=max?n:null;
}

// Isolated evaluation adapter. No runtime chat integration, no auto-upgrade,
// no redirect, no automatic retry, no tool calls or attachments. Callers
// must supply approved synthetic fixtures only; never forward chat history.
// Account free-plan status and provider data controls require separate review.
export function createGroqEvaluationAdapter(env,{fetcher=fetch,now=()=>new Date()}={}){
  let halted=false;
  const requests=cap(env.BOR_GROQ_DAILY_REQUESTS,limits.requests);
  const tokens=cap(env.BOR_GROQ_DAILY_TOKENS,limits.tokens);
  const rpm=cap(env.BOR_GROQ_MINUTE_REQUESTS,limits.rpm);
  const tpm=cap(env.BOR_GROQ_MINUTE_TOKENS,limits.tpm);
  const unavailable=reason=>({ok:false,reason});
  return async function evaluate({profile,messages,maxCompletionTokens,signal}={}){
    if(halted)return unavailable("provider_halted");
    if(env.BOR_GROQ_EVALUATION_ENABLED!=="true"||env.BOR_GROQ_FREE_PLAN_VERIFIED!=="true"||
       env.BOR_GROQ_DATA_POLICY_VERIFIED!=="true"||!env.GROQ_API_KEY||!env.DB?.prepare||
       !requests||!tokens||!rpm||!tpm)return unavailable("disabled");
    if(!Object.hasOwn(GROQ_MODELS,profile)||!Array.isArray(messages)||messages.length<1||messages.length>8||
       !messages.every(m=>m&&["system","user","assistant"].includes(m.role)&&typeof m.content==="string"&&m.content.length>0&&Object.keys(m).every(k=>k==="role"||k==="content"))||
       !Number.isSafeInteger(maxCompletionTokens)||maxCompletionTokens<1||maxCompletionTokens>1024)
       return unavailable("unsupported_input");
    const body=JSON.stringify({model:GROQ_MODELS[profile],messages,max_completion_tokens:maxCompletionTokens,reasoning_effort:profile==="standard"?"low":"medium",stream:false});
    // Conservative byte estimate plus template allowance; NOT authoritative tokenizer metering.
    const reservation=new TextEncoder().encode(JSON.stringify(messages)).length+1024+maxCompletionTokens;
    if(reservation>tokens||reservation>tpm)return unavailable("input_limit");
    if(signal?.aborted)return unavailable("cancelled");
    const date=now(), day=usageDay(date), minute=Math.floor(date.getTime()/60000);
    // Shared caps across both model IDs until account-specific independence is proven.
    // Reserve all four counters atomically; a local rejection must not
    // consume the daily allowance. After dispatch retain uncertain usage.
    // Fixed-minute buckets do not guarantee provider rolling-window capacity.
    try{
      const counters=[
        ["provider:groq:evaluation:requests",1,requests],
        ["provider:groq:evaluation:tokens",reservation,tokens],
        ["provider:groq:evaluation:minute:"+minute+":requests",1,rpm],
        ["provider:groq:evaluation:minute:"+minute+":tokens",reservation,tpm]
      ];
      const result=await env.DB.prepare(`WITH requested(subject,units,cap) AS
        (VALUES (?,?,?),(?,?,?),(?,?,?),(?,?,?)),
        blocked AS (
          SELECT 1 FROM requested r LEFT JOIN daily_usage d
          ON d.day=? AND d.subject=r.subject
          WHERE COALESCE(d.units,0)+r.units>r.cap
        )
        INSERT INTO daily_usage(day,subject,units,updated_at)
        SELECT ?,subject,units,? FROM requested
        WHERE NOT EXISTS (SELECT 1 FROM blocked)
        ON CONFLICT(day,subject) DO UPDATE SET
          units=daily_usage.units+excluded.units,updated_at=excluded.updated_at
        RETURNING subject`).bind(...counters.flat(),day,day,Math.floor(date.getTime()/1000)).all();
      if(!Array.isArray(result?.results))return unavailable("quota_unavailable");
      if(result.results.length!==4)return unavailable(result.results.length===0?"local_limit":"quota_unavailable");
    }catch{return unavailable("quota_unavailable");}
    if(signal?.aborted)return unavailable("cancelled");
    try{
      const timeout=AbortSignal.timeout(15000);
      const res=await fetcher(endpoint,{method:"POST",redirect:"manual",headers:{Authorization:"Bearer "+env.GROQ_API_KEY,"Content-Type":"application/json"},body,signal:signal?AbortSignal.any([signal,timeout]):timeout});
      if(!res.ok){
        // Stop this adapter instance on provider denial or rate limiting;
        // no retries with changed credentials or models.
        if([401,403,429].includes(res.status))halted=true;
        return unavailable(res.status===429?"provider_limit":res.status===401||res.status===403?"provider_access":"provider_unavailable");
      }
      const data=await res.json();
      const choice=data?.choices?.[0];
      const answer=choice?.message?.content;
      const used=data?.usage?.total_tokens;
      if(data?.model!==GROQ_MODELS[profile]||typeof answer!=="string"||!answer.trim()||
         !Number.isSafeInteger(used)||used<1||used>reservation){
        halted=true;return unavailable("unverified_usage_or_response");
      }
      return {ok:true,model:GROQ_MODELS[profile],response:answer,usageTokens:used,reservedTokens:reservation,partial:choice.finish_reason==="length"};
    }catch{return unavailable(signal?.aborted?"cancelled":"provider_unavailable");}
  };
}
