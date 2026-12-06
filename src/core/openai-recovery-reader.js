// Server-only, read-only transport for an already accepted response. Not a route,
// dispatch authority, independent billing attestation, or production activation.
import {readBoundedResponseText} from '../http.js';

const projectId = x => typeof x === 'string' && /^proj_[A-Za-z0-9_-]{1,123}$/.test(x);
const responseId = x => typeof x === 'string' && /^resp_[A-Za-z0-9_-]{1,250}$/.test(x);
const modelId = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const count = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
const statuses = new Set(['queued','in_progress','completed','cancelled','failed','incomplete']);
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 5000;

export function createOpenAIRecoveryReader(env, {authorizeLookup, fetchImpl = globalThis.fetch} = {}) {
  return async function readResponse(input) {
    const projectRef = input?.projectRef, id = input?.responseId;
    const configuredProject = env?.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID;
    const key = env?.BOR_CORE_OPENAI_RECOVERY_READ_KEY;
    const enabled = () => env?.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED === 'true' &&
      env.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID === configuredProject &&
      env.BOR_CORE_OPENAI_RECOVERY_READ_KEY === key;
    if (!enabled() || !projectId(configuredProject) || projectRef !== configuredProject ||
        !responseId(id) || typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key) ||
        typeof authorizeLookup !== 'function' || typeof fetchImpl !== 'function') return null;
    const target = Object.freeze({projectRef, responseId:id});
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response;
    try {
      if (await authorizeLookup(target) !== true || !enabled() || controller.signal.aborted) return null;
      response = await fetchImpl('https://api.openai.com/v1/responses/' + id, {
        method:'GET', redirect:'error', cache:'no-store', signal:controller.signal,
        headers:{Authorization:'Bearer '+key,'OpenAI-Project':configuredProject,Accept:'application/json'}
      });
      if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
      const body = await readBoundedResponseText(response, MAX_BYTES);
      if (body === null || !enabled() || controller.signal.aborted) return null;
      const raw = JSON.parse(body);
      if (raw?.object !== 'response' || raw.id !== id || !modelId(raw.model) || !statuses.has(raw.status) ||
          !hex(raw.metadata?.bor_dispatch_correlation)) return null;
      // No raw response, prompt, error payload or output leaves this boundary.
      const metadata = {bor_dispatch_correlation:raw.metadata.bor_dispatch_correlation};
      // A malformed context marker must never be projected as generic evidence.
      if (Object.hasOwn(raw.metadata, 'bor_context_digest')) {
        if (!hex(raw.metadata.bor_context_digest)) return null;
        metadata.bor_context_digest = raw.metadata.bor_context_digest;
      }
      const usage = raw.usage == null ? null : Object.freeze({input_tokens:count(raw.usage.input_tokens),
        output_tokens:count(raw.usage.output_tokens),total_tokens:count(raw.usage.total_tokens)});
      if (await authorizeLookup(target) !== true || !enabled() || controller.signal.aborted) return null;
      return Object.freeze({object:'response',id,model:raw.model,status:raw.status,metadata:Object.freeze(metadata),usage});
    } catch { return null; }
    finally {
      clearTimeout(timer);
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
    }
  };
}
