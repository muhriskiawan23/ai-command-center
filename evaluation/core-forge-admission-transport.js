// Private service-binding protocol for the BOR Forge admission verifier.
// The receiver must be exposed exclusively to the trusted Lab server.
import { createCoreForgeAdmissionVerifier } from './core-forge-lab-admission.js';
const endpoint = 'https://bor-core.internal/forge/admission';
const jsonType = 'application/json';
const bodyLimit = 8192;

async function readRequest(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('missing_request_body');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let payload = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(payload + decoder.decode());
      bytes += value.byteLength;
      if (bytes > bodyLimit) {
        void reader.cancel().catch(() => {});
        throw new Error('request_too_large');
      }
      payload += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function createPrivateForgeAdmissionReceiver(verifyAdmission) {
  if (typeof verifyAdmission !== 'function') throw new TypeError('missing_admission_verifier');
  const reply = status => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
  return async request => {
    if (request.url !== endpoint || request.method !== 'POST') return reply(404);
    if (request.headers.get('content-type') !== jsonType) return reply(415);
    try {
      const input = await readRequest(request);
      if (!input || Object.keys(input).length !== 2 ||
          !Object.hasOwn(input, 'admission') || !Object.hasOwn(input, 'session')) return reply(400);
      return reply(await verifyAdmission(input.admission, input.session) === true ? 204 : 403);
    } catch {
      return reply(403);
    }
  };
}

export function createPrivateCoreForgeAdmissionService(db, dependencies) {
  const verifyAdmission = createCoreForgeAdmissionVerifier(db, dependencies);
  return Object.freeze({ fetch: createPrivateForgeAdmissionReceiver(verifyAdmission) });
}

export function createPrivateForgeAdmissionClient(binding) {
  if (typeof binding?.fetch !== 'function') throw new TypeError('missing_private_service_binding');
  return async (admission, session) => {
    try {
      const body = JSON.stringify({
        admission,
        session: {
          authenticated: session?.authenticated,
          githubUserId: session?.githubUserId,
          sessionRef: session?.sessionRef,
        },
      });
      if (new TextEncoder().encode(body).byteLength > bodyLimit) return false;
      const signal = AbortSignal.timeout(3000);
      const request = new Request(endpoint, {
        // Workerd service bindings accept manual redirect handling. The client below rejects all redirects.
        method: 'POST', headers: { 'content-type': jsonType }, body, redirect: 'manual', signal,
      });
      const response = await binding.fetch(request);
      return !signal.aborted && !response.redirected && response.status === 204 && response.body === null;
    } catch {
      return false;
    }
  };
}
