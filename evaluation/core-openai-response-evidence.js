// Read-only evaluation. Both readers are trusted, project-scoped services.
import {normalizeTextUsageReceipt} from '../src/provider-usage-receipt.js';

const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const operation = value => typeof value === 'string' && /^task-budget:[a-f0-9]{64}$/.test(value);
const responseId = value => typeof value === 'string' && /^resp_[A-Za-z0-9_-]{1,250}$/.test(value);
const bindingKeys = ['userId', 'workspaceId', 'taskId', 'stepId', 'runId', 'operationKey', 'bindingDigest', 'pricingDigest', 'modelId'];
const active = new Set(['queued', 'in_progress']);
const terminal = new Set(['completed', 'cancelled', 'failed', 'incomplete']);

function projectReceipt(row, binding, projectRef) {
  if (row?.projectRef !== projectRef || row?.provider !== 'openai' ||
      !bindingKeys.every(key => row[key] === binding[key]) ||
      !responseId(row.responseId) || !digest(row.correlation) ||
      !Number.isSafeInteger(row.inputBound) || row.inputBound < 1 ||
      !Number.isSafeInteger(row.outputBound) || row.outputBound < 0) return null;
  return {
    responseId: row.responseId, correlation: row.correlation,
    inputBound: row.inputBound, outputBound: row.outputBound
  };
}

export function createOpenAIResponseEvidence({projectRef, readDispatchReceipt, readResponse} = {}) {
  if (!id(projectRef) || typeof readDispatchReceipt !== 'function' || typeof readResponse !== 'function') {
    throw Error('provider_evidence_config_required');
  }

  return Object.freeze({async inspect(input) {
    const binding = Object.freeze({
      userId: input?.scope?.userId, workspaceId: input?.scope?.workspaceId, taskId: input?.scope?.taskId,
      stepId: input?.stepId, runId: input?.runId, operationKey: input?.operationKey,
      bindingDigest: input?.bindingDigest, pricingDigest: input?.pricingDigest, modelId: input?.modelId
    });
    const {userId, workspaceId, taskId, stepId, runId, operationKey, bindingDigest, pricingDigest, modelId} = binding;
    if (![userId, workspaceId, taskId, stepId, runId, modelId].every(id) ||
        !operation(operationKey) || !digest(bindingDigest) || !digest(pricingDigest)) {
      throw Error('invalid_provider_evidence_binding');
    }
    const result = (status, details = {}) => Object.freeze({status, ...details, authorization: 'not_granted'});
    // The recovery caller may pin the exact local dispatch snapshot. Copy it
    // synchronously before either asynchronous reader can run.
    const expected = input.expectedDispatch === undefined ? null : {
      projectRef: input.expectedDispatch?.projectRef,
      responseId: input.expectedDispatch?.responseId,
      correlation: input.expectedDispatch?.correlation,
      inputBound: input.expectedDispatch?.inputBound,
      outputBound: input.expectedDispatch?.outputBound
    };
    if (expected && (expected.projectRef !== projectRef || !responseId(expected.responseId) ||
        !digest(expected.correlation) || !Number.isSafeInteger(expected.inputBound) || expected.inputBound < 1 ||
        !Number.isSafeInteger(expected.outputBound) || expected.outputBound < 0)) return result('evidence_unavailable');
    let response, receipt;
    try {
      receipt = projectReceipt(await readDispatchReceipt(binding), binding, projectRef);
      if (!receipt || expected && (receipt.responseId !== expected.responseId ||
          receipt.correlation !== expected.correlation || receipt.inputBound !== expected.inputBound ||
          receipt.outputBound !== expected.outputBound)) return result('evidence_unavailable');
      const raw = await readResponse(Object.freeze({projectRef, responseId: receipt.responseId}));
      // Pin only the evidence fields before the second asynchronous receipt read.
      // Never retain or project raw response content into the recovery result.
      response = {object: raw?.object, id: raw?.id, model: raw?.model, status: raw?.status,
        metadata: {bor_dispatch_correlation: raw?.metadata?.bor_dispatch_correlation},
        usage: {input_tokens: raw?.usage?.input_tokens, output_tokens: raw?.usage?.output_tokens,
          total_tokens: raw?.usage?.total_tokens}};
      const current = projectReceipt(await readDispatchReceipt(binding), binding, projectRef);
      if (!current || JSON.stringify(current) !== JSON.stringify(receipt)) return result('evidence_unavailable');
    } catch {
      return result('evidence_unavailable');
    }
    if (response?.object !== 'response' || response.id !== receipt.responseId || response.model !== modelId ||
        response.metadata?.bor_dispatch_correlation !== receipt.correlation) return result('evidence_unavailable');

    const providerStatus = response.status;
    if (active.has(providerStatus)) return result('provider_active', {providerStatus});
    if (!terminal.has(providerStatus)) return result('evidence_unavailable');

    // The Responses API field names differ from the common text receipt shape.
    const metered = normalizeTextUsageReceipt({
      id: response.id, model: response.model,
      usage: {
        prompt_tokens: response.usage?.input_tokens,
        completion_tokens: response.usage?.output_tokens,
        total_tokens: response.usage?.total_tokens
      }
    }, modelId);
    if (!metered || metered.inputTokens > receipt.inputBound || metered.outputTokens > receipt.outputBound) {
      return result('terminal_usage_unverified', {providerStatus});
    }
    const {inputTokens, outputTokens, totalTokens} = metered;
    return result('terminal_usage_observed', {
      providerStatus, usage: Object.freeze({inputTokens, outputTokens, totalTokens})
    });
  }});
}
