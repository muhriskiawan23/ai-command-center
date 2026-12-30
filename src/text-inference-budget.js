import { calculateProviderCostMicroUsd, parseUsdMicro } from "./credit-metering.js";
import { usageDay, consumeUsage } from "./daily-limits.js";
import { reserveProviderBudget } from "./provider-budget-pools.js";
import { readWorkersMeteredResponse } from "./doku-workers-metered-response.js";
import { settleMeasuredTextUsage } from "./provider-usage-receipt.js";
import { DEFAULT_MODEL_ID } from "./model-gateway.js";
import { GPT_OSS_MODEL_ID } from "./gpt-oss.js";
import { NUMERIC_VISION_MODEL, validateImageVision } from "./image-vision.js";

const RATES = new Map([
  [DEFAULT_MODEL_ID, [293_000n, 2_253_000n]],
  [GPT_OSS_MODEL_ID, [350_000n, 750_000n]],
  [NUMERIC_VISION_MODEL, [100_000n, 300_000n]]
]);
export const WORKERS_TEXT_BUDGET_COUNTER = "provider:workers-ai:text:global:micro-usd";
const COUNTER = WORKERS_TEXT_BUDGET_COUNTER;
const TEMPLATE_ALLOWANCE = 8192;
// Lower bound only, across the metered model set. Real requests reserve more.
export const WORKERS_TEXT_MIN_RESERVATION = Math.min(...[...RATES.values()].map(([inputRateMicroUsdPerMillion, outputRateMicroUsdPerMillion]) => Number(calculateProviderCostMicroUsd({inputTokens:TEMPLATE_ALLOWANCE,outputTokens:1,inputRateMicroUsdPerMillion,outputRateMicroUsdPerMillion}))));

export class TextInferenceBudgetError extends Error {
  constructor(reason) {
    super("Text inference budget unavailable");
    this.name = "TextInferenceBudgetError";
    this.reason = reason;
  }
}

export function withTextInferenceBudget(env, bucket = "other", identity = null, commercialMeter = null, additionalBudget = null) {
  const configured = env.BOR_TEXT_AI_DAILY_USD_LIMIT;
  if (!commercialMeter && (!env.AI?.run || (configured === undefined && env.BOR_TEXT_PROVIDER_POOLS_ENABLED !== "true"))) return env;

  let limit = null;
  try {
    const parsed = parseUsdMicro(configured);
    if (parsed <= BigInt(Number.MAX_SAFE_INTEGER)) limit = Number(parsed);
  } catch {
    // A present but invalid limit must never enable unrestricted paid inference.
  }

  return {
    ...env,
    AI: {
      async run(model, payload, options) {
        // Vision uses a separate payload and quota. Meter each text call,
        // including retries, against the same account-wide text budget.
        if (!payload?.messages && !commercialMeter) return env.AI.run(model, payload, options);
        const rates = RATES.get(model);
        const vision = model === NUMERIC_VISION_MODEL;
        const outputTokens = vision ? payload.max_completion_tokens : payload.max_tokens;
        if (vision) {
          const parts = payload.messages?.[0]?.content;
          if (payload.messages?.length !== 1 || payload.messages[0]?.role !== "user" || !Array.isArray(parts) || parts.length !== 2 ||
              parts[0]?.type !== "text" || typeof parts[0].text !== "string" || parts[0].text.length > 6000 ||
              parts[1]?.type !== "image_url" || !validateImageVision({name:"input.jpg",dataUrl:parts[1]?.image_url?.url}) ||
              outputTokens !== 650 || payload.chat_template_kwargs?.enable_thinking !== false || payload.stream !== false || payload.store !== false || payload.tools) {
            throw new TextInferenceBudgetError("unavailable");
          }
        }
        if (limit === null || !rates || !Array.isArray(payload?.messages) || !env.AI?.run ||
          !Number.isSafeInteger(outputTokens) || outputTokens < 1 ||
          !env.DB?.prepare) {
          throw new TextInferenceBudgetError("unavailable");
        }
        if (options?.signal?.aborted) throw options.signal.reason;

        const bytes = new TextEncoder().encode(JSON.stringify(payload.messages)).length;
        const reserved = Number(calculateProviderCostMicroUsd({
          inputTokens: bytes + TEMPLATE_ALLOWANCE,
          outputTokens,
          inputRateMicroUsdPerMillion: rates[0],
          outputRateMicroUsdPerMillion: rates[1]
        }));
        // An optional server-selected sub-budget is supplementary to the
        // existing account-wide provider cap; it never replaces that cap.
        if (additionalBudget) {
          const cap = additionalBudget.limit;
          if (additionalBudget.subject !== 'provider:workers-ai:text:automation:micro-usd' ||
              !Number.isSafeInteger(cap) || cap <= 0 || cap > limit ||
              await consumeUsage(env, usageDay(), additionalBudget.subject, reserved, cap) === null)
            throw new TextInferenceBudgetError("exhausted");
        }
        const trackReceipt = (commercialMeter || env.BOR_WORKERS_TEXT_SETTLEMENT_ENABLED === "true") && model === DEFAULT_MODEL_ID && !payload.tools?.length && !payload.stream && (bucket === "guest" || bucket === "user") && payload.messages.every(m => typeof m?.content === "string" && !m.tool_calls && m.role !== "tool");
        let paidMeter;
        try { paidMeter = await commercialMeter?.(); }
        catch { throw new TextInferenceBudgetError("unavailable"); }
        const paidHold = await paidMeter?.reserve({model,payload,inputBound:bytes+TEMPLATE_ALLOWANCE,outputBound:outputTokens,minimumRates:rates});
        if (paidMeter && !paidHold) throw new TextInferenceBudgetError("exhausted");
        let total;
        try {
          total = await reserveProviderBudget(env, usageDay(), "workers", COUNTER, reserved, limit, model === DEFAULT_MODEL_ID && !payload.tools?.length ? bucket : "other", identity, trackReceipt);
        } catch {
          await paidHold?.releaseUndispatched();
          throw new TextInferenceBudgetError("unavailable");
        }
        if (total === null) {
          await paidHold?.releaseUndispatched();
          throw new TextInferenceBudgetError("exhausted");
        }
        // Keep the reservation even if the provider errors. The provider may
        // already have billed the attempt when a timeout or disconnect occurs.
        if (options?.signal?.aborted) {
          await paidHold?.releaseUndispatched();
          throw options.signal.reason;
        }
        paidHold?.markDispatched();
        // Isolated staging: capture the receipt from the same native provider response.
        let result;
        try {
          const stagingMeter=paidHold && env.BOR_DOKU_STAGE === "isolated-staging" && env.BOR_DOKU_CREDIT_METERING_ENABLED === "true";
          if(stagingMeter){
            let raw;
            try{raw=await env.AI.run(model,payload,{...options,returnRawResponse:true});}
            catch(error){
              console.warn("DOKU_WORKERS_METERED_RESPONSE_REJECTED",{reason:"provider_call_threw",httpStatus:null});
              throw error;
            }
            result=await readWorkersMeteredResponse(raw,model);
          }else result=await env.AI.run(model,payload,options);
          if(paidHold){
            let completed;
            try{completed=await paidHold.complete(result);}
            catch(error){
              if(stagingMeter)console.warn("DOKU_WORKERS_METERED_RESPONSE_REJECTED",{reason:"settlement_threw",httpStatus:null});
              throw error;
            }
            if(!completed){
              if(stagingMeter)console.warn("DOKU_WORKERS_METERED_RESPONSE_REJECTED",{reason:"settlement_not_confirmed",httpStatus:null});
              throw new TextInferenceBudgetError("provider_reconciliation_required");
            }
            // Confirmed settlement only; no prompt, answer or receipt identifier.
            if(stagingMeter)console.info("DOKU_WORKERS_METERED_RESPONSE_SETTLED",{
              model:result.model,promptTokens:result.usage.prompt_tokens,
              completionTokens:result.usage.completion_tokens,totalTokens:result.usage.total_tokens
            });
          }
        } catch(error) {
          // Dispatch already started: never present an uncertain debit as retryable.
          if(paidHold)throw new TextInferenceBudgetError("provider_reconciliation_required");
          throw error;
        }
        if (trackReceipt && !options?.signal?.aborted && typeof result?.response === "string" && result.response.trim()) {
          await settleMeasuredTextUsage(env, total, result, model, bytes + TEMPLATE_ALLOWANCE, outputTokens, rates);
        }
        return result;
      }
    }
  };
}
