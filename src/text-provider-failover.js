import { calculateProviderCostMicroUsd, parseUsdMicro } from "./credit-metering.js";
import { usageDay } from "./daily-limits.js";
import { reserveProviderBudget } from "./provider-budget-pools.js";
import { settleMeasuredTextUsage } from "./provider-usage-receipt.js";
import { DEFAULT_MODEL_ID } from "./model-gateway.js";
import { safeAiBindingFailure } from "./safe-error.js";
import { TextInferenceBudgetError } from "./text-inference-budget.js";
import { readLunaCompletionStream } from "./luna-completion-stream.js";
import { createGuardedDraft } from "./guarded-answer-preview.js";
import { readWorkersTextStream } from "./workers-text-stream.js";

export const BACKUP_MODEL = "gpt-6-luna";
const ENDPOINT = "https://api.openai.com/v1/chat/completions";
export const LUNA_TEXT_BUDGET_COUNTER = "provider:openai:backup:text:global:micro-usd";
const COUNTER = LUNA_TEXT_BUDGET_COUNTER;
const TEMPLATE_ALLOWANCE = 8192;
const INPUT_RATE = 100_000n;
const OUTPUT_RATE = 500_000n;
export const LUNA_TEXT_MIN_RESERVATION = Number(calculateProviderCostMicroUsd({inputTokens:TEMPLATE_ALLOWANCE,outputTokens:1,inputRateMicroUsdPerMillion:INPUT_RATE,outputRateMicroUsdPerMillion:OUTPUT_RATE}));

function mayFailOver(error) {
  // A legitimate exhausted local reservation can use the independently
  // metered alternate provider. Invalid configuration/storage is not a bypass.
  if (error instanceof TextInferenceBudgetError) return error.reason === "exhausted";
  const failure = safeAiBindingFailure(error);
  if (["daily_ai_allocation_exhausted", "provider_capacity_exceeded", "upstream_timeout"].includes(failure.category)) return true;
  if (failure.httpStatus === 429 || failure.httpStatus >= 500) return true;
  return typeof error?.message === "string" &&
    /^(?:AiError:\s*)*you have used up your daily free allocation of 10,000 neurons\b/i.test(error.message);
}

export function withTextProviderFailover(env, fetcher = fetch, bucket = "other", identity = null) {
  if (env.BOR_TEXT_BACKUP_ENABLED !== "true" || !env.BOR_TEXT_BACKUP_API_KEY ||
    !env.DB?.prepare || !env.AI?.run) return env;

  let limit;
  try {
    const parsed = parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT);
    if (parsed <= 0n || parsed > BigInt(Number.MAX_SAFE_INTEGER)) return env;
    limit = Number(parsed);
  } catch {
    return env;
  }

  const preferLuna = env.BOR_TEXT_LUNA_PRIMARY === "true";
  // Candidate-only opt-in: an ambiguous paid dispatch must not start another
  // provider attempt. Leave existing routing unchanged until explicitly enabled.
  const strict = env.BOR_CORE_STRICT_PROVIDER_DISPATCH === "true";
  let attempted = false;
  // Request-local hold: an uncertain dispatch must not be mistaken for a
  // pre-dispatch budget denial or permit another routed inference.
  let reconciliationRequired = false;
  let routedTextInFlight = false;
  const reconciliationError = () => {
    reconciliationRequired = true;
    return new TextInferenceBudgetError("provider_reconciliation_required");
  };
  const localDenial = reason => ["budget_limit", "unsupported_input", "unsupported_tools", "input_limit"].includes(reason);
  // A confirmed access denial is terminal for this request; do not retry with the same credentials.
  let accessDenied = false;

  async function tryLuna(payload, signal, report = () => {}, options = {}) {
    const previewEnabled = preferLuna && env.BOR_LUNA_PROVIDER_STREAM_ENABLED === "true" && env.BOR_LUNA_BROWSER_STREAM_ENABLED === "true" && typeof options.onDraft === "function" && !payload?.tools?.length;
    const fileChat = env.BOR_FILE_CHAT === true;
    const outputCeiling = previewEnabled && options.lunaLongOutput === true ? 16384 : 2200;
    if (accessDenied) { report("provider_access"); return null; }
    if (signal?.aborted || !Array.isArray(payload?.messages) ||
      !payload.messages.length || !payload.messages.every(message =>
        ["system", "assistant", "user", "tool"].includes(message?.role) &&
        (typeof message.content === "string" || (message.role === "assistant" && message.content === null)) &&
        (message.role !== "tool" || (typeof message.tool_call_id === "string" && typeof message.name === "string")) &&
        (message.role !== "assistant" || message.tool_calls === undefined ||
          (Array.isArray(message.tool_calls) && message.tool_calls.every(call =>
            typeof call?.id === "string" && call?.type === "function" &&
            typeof call?.function?.name === "string" && typeof call?.function?.arguments === "string")))) ||
      !Number.isSafeInteger(payload.max_tokens) || payload.max_tokens < 1 ||
      payload.max_tokens > outputCeiling) { report("unsupported_input"); return null; }

    const messages = payload.messages.map(message => {
      if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
        return { role: message.role, content: message.content, tool_calls: message.tool_calls };
      }
      if (message.role === "tool") {
        return { role: message.role, tool_call_id: message.tool_call_id, name: message.name, content: message.content };
      }
      return { role: message.role, content: message.content };
    });
    const tools = Array.isArray(payload.tools) && payload.tools.length
      ? payload.tools.map(tool => tool?.type === "function" ? tool : ({
          type: "function",
          function: { name: tool?.name, description: tool?.description, parameters: tool?.parameters }
        }))
      : undefined;
    if (tools?.some(tool => !/^[a-zA-Z0-9_-]{1,64}$/.test(tool?.function?.name || "") ||
      !tool.function.parameters || typeof tool.function.parameters !== "object")) { report("unsupported_tools"); return null; }
    const bytes = new TextEncoder().encode(JSON.stringify({ messages, tools })).length;
    if (bytes > (fileChat ? 600_000 : 64_000)) { report("input_limit"); return null; }
    const costFor = outputTokens => Number(calculateProviderCostMicroUsd({
      inputTokens: bytes + TEMPLATE_ALLOWANCE,
      outputTokens,
      inputRateMicroUsdPerMillion: INPUT_RATE,
      outputRateMicroUsdPerMillion: OUTPUT_RATE
    }));
    const trackReceipt = env.BOR_LUNA_TEXT_SETTLEMENT_ENABLED === "true" && !tools && (bucket === "guest" || bucket === "user") && messages.every(m => typeof m.content === "string" && !m.tool_calls && m.role !== "tool");
    let stage = "budget", draft, providerChunks=0;
    try {
      // Only a verified server-side owner preview can lower its allowance.
      // A rejected atomic reservation changes no counters. Never retry a paid
      // provider request, cross a pool, or lower the limit on storage errors.
      const day=usageDay();
      // File chats may need to write a whole file back.
      let admittedTokens=payload.max_tokens;
      if(fileChat&&!tools)admittedTokens=Math.max(admittedTokens,8192);
      let total = await reserveProviderBudget(env, day, "luna", COUNTER, costFor(admittedTokens), limit, tools ? "other" : bucket, identity, trackReceipt);
      if(total===null&&fileChat&&!previewEnabled&&admittedTokens>payload.max_tokens){
        admittedTokens=payload.max_tokens;
        total=await reserveProviderBudget(env,day,"luna",COUNTER,costFor(admittedTokens),limit,tools?"other":bucket,identity,trackReceipt);
      }
      if(total===null&&previewEnabled&&options.lunaLongOutput===true){
        for(const candidate of [4096,2200]){
          if(candidate>=admittedTokens)continue;
          if(signal?.aborted)break;
          admittedTokens=candidate;
          total=await reserveProviderBudget(env,day,"luna",COUNTER,costFor(admittedTokens),limit,bucket,identity,trackReceipt);
          if(total!==null)break;
        }
      }
      if (total === null || signal?.aborted) { report(signal?.aborted ? "cancelled" : "budget_limit"); return null; }
      stage = "provider";
      // Opt-in reasoning only on longer, tool-free requests. The existing metered
      // completion cap includes reasoning tokens; no extra provider call is added.
      const enhancedReasoning = (env.BOR_TEXT_PROVIDER_POOLS_ENABLED !== "true" || bucket === "other") && env.BOR_ANSWER_QUALITY_PROFILE === "enhanced" &&
        env.BOR_TEXT_LUNA_REASONING_LOW_ENABLED === "true" && admittedTokens >= 1800 && !tools &&
        !messages.some(message => message.role === "tool" || message.tool_calls);
      // Allow a bounded connection/response window while preserving the outer request deadline.
      const stream = env.BOR_LUNA_PROVIDER_STREAM_ENABLED === "true" && (env.BOR_LUNA_BROWSER_STREAM_ENABLED !== "true" || previewEnabled) && !tools && !messages.some(m=>m.role==="tool"||m.tool_calls);
      const timeout = AbortSignal.timeout(previewEnabled || fileChat ? 90000 : enhancedReasoning ? 20000 : 15000);
      if(previewEnabled && stream) draft=createGuardedDraft(env,messages.filter(m=>m.role==="system").map(m=>m.content),event=>{if(!signal?.aborted)options.onDraft(event);});
      const providerSignal = signal ? AbortSignal.any([signal,timeout]) : timeout;
      const response = await fetcher(ENDPOINT, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: "Bearer " + env.BOR_TEXT_BACKUP_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: BACKUP_MODEL, messages, store: false, reasoning_effort: enhancedReasoning ? "low" : "none",
          max_completion_tokens: admittedTokens,
          ...(stream ? { stream:true,stream_options:{include_usage:true} } : {}),
          ...(tools ? { tools, tool_choice: "auto" } : {})
        }),
        signal: providerSignal
      });
      if (!response.ok) {
        const status = response.status;
        if (status === 401 || status === 403) {
          accessDenied = true;
          // Operational diagnostic: numeric status only, never the response body or credentials.
          try { console.log({ event: "BOR_AI_LUNA_ACCESS_DENIED", status }); } catch {}
        }
        report(status === 401 || status === 403 ? "provider_access" : status === 429 ? "provider_limit" : status >= 500 ? "provider_unavailable" : status === 400 || status === 404 || status === 422 ? "provider_request" : "provider_other");
        return null;
      }
      stage = "response";
      // Keep provider chunks internal until the complete answer passes the existing output guard.
      const result = stream ? await readLunaCompletionStream(response,{signal:providerSignal,...(previewEnabled?{maxBytes:16_000_000,maxTextChars:160_000,onDelta:delta=>{providerChunks++;draft?.push(delta);}}:{})}) : await response.json();
      const message = result.choices?.[0]?.message;
      const answer = message?.content;
      if ((typeof answer === "string" && answer.trim()) || (Array.isArray(message?.tool_calls) && message.tool_calls.length)) {
        if (trackReceipt && !signal?.aborted && typeof answer === "string" && answer.trim() && !message.tool_calls?.length) {
          await settleMeasuredTextUsage(env, total, result, BACKUP_MODEL, bytes + TEMPLATE_ALLOWANCE, admittedTokens, [INPUT_RATE, OUTPUT_RATE]);
        }
        const protectedOutput=draft&&!draft.finish(answer);
        const streamMetrics=draft?{borStreamMetrics:{admittedTokens,providerChunks,guard:draft.diagnosticStatus(),outputTokens:Number.isSafeInteger(result.usage?.completion_tokens)&&result.usage.completion_tokens>=0&&result.usage.completion_tokens<=admittedTokens?result.usage.completion_tokens:null}}:{};
        if(protectedOutput)return {response:"",borProtectedOutput:true,borTextBackupModel:BACKUP_MODEL,borTextLunaPrimary:preferLuna,...streamMetrics};
        return { choices: [{ message, ...(result.choices[0].finish_reason === "length" ? { finish_reason: "length" } : {}) }], response: typeof answer === "string" ? answer : "", borTextBackupModel: BACKUP_MODEL, borTextLunaPrimary: preferLuna,...streamMetrics };
      }
      draft?.reset();
      report("empty_response");
    } catch (error) {
      draft?.reset();
      // Only report fixed categories; never log the error body, key or request.
      report(stage === "budget" ? "budget_error" : signal?.aborted ? "cancelled" : error?.name === "TimeoutError" || error?.name === "AbortError" ? "provider_timeout" : stage === "response" ? "invalid_response" : "provider_transport");
      // Paid attempts remain reserved even if their outcome is ambiguous.
    }
    return null;
  }

  return {
    ...env,
    __borLunaStreamReady: preferLuna && env.BOR_LUNA_PROVIDER_STREAM_ENABLED === "true" && env.BOR_LUNA_BROWSER_STREAM_ENABLED === "true",
    AI: {
      async run(model, payload, options) {
        const signal = options?.signal;
        if (strict && reconciliationRequired) throw reconciliationError();
        if (strict && routedTextInFlight) throw new TextInferenceBudgetError("provider_in_flight");
        if (model !== DEFAULT_MODEL_ID) return env.AI.run(model, payload, options);
        // Claim synchronously before any asynchronous budget admission. Reject,
        // rather than queue, a second routed default-text call on this wrapper.
        if (strict) routedTextInFlight = true;
        try {
        if (preferLuna) {
          signal?.throwIfAborted();
          let reason = "unknown";
          const answer = await tryLuna(payload, signal, value => { reason = value; },options);
          if (answer) return answer;
          signal?.throwIfAborted();
          if (strict && !localDenial(reason)) {
            throw reconciliationError();
          }
          const cappedPayload=options?.lunaLongOutput===true?{...payload,max_tokens:Math.min(payload.max_tokens,2200)}:payload;
          // The backup model has a much smaller context: cut long file text and say so.
          const fallbackPayload=env.BOR_FILE_CHAT===true?{...cappedPayload,messages:cappedPayload.messages.map(m=>typeof m.content==="string"&&m.content.length>40000?{...m,content:m.content.slice(0,40000)+"\n\n[TRUNCATED: only the beginning of the files is available to this model. Tell the user the files were not fully read.]"}:m)}:cappedPayload;
          // The server-issued preview callback is required: no public or tool
          // request gains streaming access through the fallback route.
          const previewFallback=env.BOR_LUNA_PROVIDER_STREAM_ENABLED==="true"&&env.BOR_LUNA_BROWSER_STREAM_ENABLED==="true"&&options?.lunaLongOutput===true&&typeof options.onDraft==="function"&&!payload.tools?.length&&payload.messages?.every(m=>typeof m.content==="string"&&!m.tool_calls&&m.role!=="tool");
          let fallback;
          try {
          if(previewFallback){
            const draft=createGuardedDraft(env,payload.messages.filter(m=>m.role==="system").map(m=>m.content),event=>{if(!signal?.aborted)options.onDraft(event);});
            let providerChunks=0;
            try{
              // Same metered binding and cap as before; no new call or bypass.
              const upstream=await env.AI.run(model,{...fallbackPayload,stream:true},{signal});
              signal?.throwIfAborted();
              if(typeof upstream?.getReader==="function"){
                const answer=await readWorkersTextStream(upstream,{signal,onDelta:delta=>{providerChunks++;draft.push(delta);}});
                const allowed=draft.finish(answer);
                fallback={response:allowed?answer:"",...(allowed?{}:{borProtectedOutput:true}),borStreamMetrics:{admittedTokens:fallbackPayload.max_tokens,providerChunks,guard:draft.diagnosticStatus(),outputTokens:null}};
              }else if(typeof upstream?.response==="string"){
                // Some provider environments return a final JSON answer rather
                // than a stream. Never simulate streaming in that case.
                fallback={...upstream,borStreamMetrics:{admittedTokens:fallbackPayload.max_tokens,providerChunks:0,guard:"provider_final_only",outputTokens:null}};
              }else throw Error("unexpected workers fallback envelope");
            }catch(error){draft.reset();throw error;}
          }else fallback=await env.AI.run(model,fallbackPayload,options?.lunaLongOutput===true?{signal}:options);
          } catch (error) {
            // The alternate has now been attempted. Only a recognized local
            // admission denial can remain a budget error in strict mode.
            if (strict && !(error instanceof TextInferenceBudgetError && ["exhausted", "unavailable"].includes(error.reason))) throw reconciliationError();
            throw error;
          }
          try { console.log({ event: "BOR_AI_LUNA_FALLBACK", reason }); } catch {}
          return fallback && typeof fallback === "object" && !Array.isArray(fallback) && typeof fallback.getReader !== "function" ? { ...fallback, borLunaFallbackReason: reason } : fallback;
        }
        try {
          return await env.AI.run(model, payload, options);
        } catch (primaryError) {
          if (attempted || signal?.aborted || !mayFailOver(primaryError)) throw primaryError;
          if (strict && !(primaryError instanceof TextInferenceBudgetError && primaryError.reason === "exhausted")) {
            throw reconciliationError();
          }
          attempted = true;
          let reason = "unknown";
          const answer = await tryLuna(payload, signal, value => { reason = value; });
          if (answer) return answer;
          if (strict && !localDenial(reason)) throw reconciliationError();
          throw primaryError;
        }
        } finally {
          if (strict) routedTextInFlight = false;
        }
      }
    }
  };
}
