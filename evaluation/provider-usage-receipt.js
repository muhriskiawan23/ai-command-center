// Evaluation only. Never changes a provider budget or dispatches a request.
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
