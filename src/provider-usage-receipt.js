// Pure validation. Never changes a provider budget or dispatches a request.
// A caller must establish the actual response model and billing semantics separately.
export function normalizeTextUsageReceipt(response, expectedModel) {
  if (typeof expectedModel !== "string" || !expectedModel || !response ||
      response.model !== expectedModel || typeof response.id !== "string" ||
      !response.id.trim()) return null;
  const usage = response.usage;
  if (!usage || typeof usage !== "object") return null;
  const {prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens} = usage;
  if (![inputTokens, outputTokens, totalTokens].every(Number.isSafeInteger) ||
      inputTokens < 1 || outputTokens < 0 || totalTokens < 1 ||
      !Number.isSafeInteger(inputTokens + outputTokens) ||
      inputTokens + outputTokens !== totalTokens) return null;
  return { requestId: response.id, model: expectedModel, inputTokens, outputTokens, totalTokens };
}

import {calculateProviderCostMicroUsd} from "./credit-metering.js";
import {settleProviderBudget} from "./provider-budget-pools.js";

// A missing, incomplete, over-bound or mismatched receipt retains the reservation.
// Caller supplies the existing metered rate and original request bounds.
// No token estimate, cache discount, or user-supplied receipt is accepted.
export async function settleMeasuredTextUsage(env, reservation, response, model, inputBound, outputBound, rates){
  if(!reservation?.receipt||!Number.isSafeInteger(inputBound)||inputBound<1||
    !Number.isSafeInteger(outputBound)||outputBound<0)return false;
  try {
    const usage=normalizeTextUsageReceipt(response,model);
    if(!usage||usage.inputTokens>inputBound||usage.outputTokens>outputBound)return false;
    const actual=Number(calculateProviderCostMicroUsd({
      inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,
      inputRateMicroUsdPerMillion:rates[0],outputRateMicroUsdPerMillion:rates[1]
    }));
    return await settleProviderBudget(env,reservation.receipt,actual);
  } catch { return false; }
}
