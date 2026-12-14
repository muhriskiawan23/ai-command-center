// Opt-in read-only transport for the provider evidence evaluator.
// Use a trusted project-scoped credential. Nothing mounts this on a route.
import {readBoundedResponseText} from '../src/http.js';

const endpoint = 'https://api.openai.com/v1/responses/';
const projectId = x => typeof x === 'string' && /^proj_[A-Za-z0-9_-]{1,96}$/.test(x);
const organizationId = x => typeof x === 'string' && /^org[-_][A-Za-z0-9_-]{1,96}$/.test(x);
const responseId = x => typeof x === 'string' && /^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const keyFormat = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(x);
const modelFormat = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(x);
const correlationFormat = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const statuses = new Set(['queued', 'in_progress', 'completed', 'cancelled', 'failed', 'incomplete']);
const maxBytes = 128 * 1024;

export function createOpenAIResponseReader({projectRef, organizationRef, apiKey, fetchImpl = (...args) => fetch(...args)} = {}) {
  if (!projectId(projectRef) || (organizationRef !== undefined && !organizationId(organizationRef)) ||
      !keyFormat(apiKey) || typeof fetchImpl !== 'function') throw Error('response_reader_config_required');

  return async function readResponse(target) {
    if (target?.projectRef !== projectRef || !responseId(target.responseId)) return null;
    const expectedId = target.responseId;
    const headers = {
      Authorization: 'Bearer ' + apiKey,
      'OpenAI-Project': projectRef,
      Accept: 'application/json'
    };
    if (organizationRef) headers['OpenAI-Organization'] = organizationRef;
    try {
      const response = await fetchImpl(endpoint + expectedId, {
        headers, method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5_000)
      });
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      const length = response.headers.get('content-length');
      if (response.status !== 200 || response.redirected || mime !== 'application/json' ||
          (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      const value = JSON.parse(await readBoundedResponseText(response, maxBytes));
      const correlation = value?.metadata?.bor_dispatch_correlation;
      if (value?.id !== expectedId || value.object !== 'response' || !modelFormat(value.model) ||
          !statuses.has(value.status) || !correlationFormat(correlation)) return null;
      const {input_tokens, output_tokens, total_tokens} = value.usage ?? {};
      const usage = [input_tokens, output_tokens, total_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
        ? Object.freeze({input_tokens, output_tokens, total_tokens}) : null;
      return Object.freeze({id: value.id, object: 'response', model: value.model, status: value.status,
        metadata: Object.freeze({bor_dispatch_correlation: correlation}), usage});
    } catch {
      return null;
    }
  };
}
