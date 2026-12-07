// Isolated DANA onboarding boundary. Intentionally no payments, network, or storage.
export const DANA_SANDBOX_ORIGIN = 'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const commonHeaders = Object.freeze({
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
});
function reply(status, body, extra = {}) {
  return new Response(body, {status, headers: {...commonHeaders, 'content-type':'text/plain; charset=utf-8', ...extra}});
}
function methodNotAllowed(allow) {
  return reply(405, 'Method not allowed.', {'allow':allow});
}
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.origin !== DANA_SANDBOX_ORIGIN) return reply(404, 'Not found.');
    const path = url.pathname;
    if (path === '/health') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return new Response(JSON.stringify({service:'dana-sandbox',phase:'onboarding',paymentEnabled:false,bindingEnabled:false}), {
        status:200, headers:{...commonHeaders,'content-type':'application/json; charset=utf-8'}
      });
    }
    if (path === '/v1.0/debit/notify') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      // Never acknowledge a payment until signature verification, authoritative
      // status and atomic durable settlement have been implemented and reviewed.
      return reply(503, 'Payment notification processing is not enabled.');
    }
    if (path === '/v1.0/auth/redirect') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      // Binding is out of scope; never reflect or exchange authCode/state.
      return reply(403, 'Account binding is not enabled.');
    }
    if (path === '/checkout/return') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return reply(200, 'Sandbox checkout return. Payment has not been verified. No package or credits have been activated.');
    }
    return reply(404, 'Not found.');
  }
};
