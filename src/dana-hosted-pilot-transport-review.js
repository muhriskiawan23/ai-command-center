const createOrderPath = '/payment-gateway/v1.0/debit/payment-host-to-host.htm';
const gateway = 'https://api.saas.dana.id';
const responseLimit = 16_384;
const providerReference = /^[A-Za-z0-9._-]{1,64}$/;
const rejectionCodes = new Set(['4005400', '4005401', '4005402', '4015400', '4035402', '4035405', '4035415', '4045408']);

async function readJson(response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0;
  let content = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return JSON.parse(content + decoder.decode());
      size += value.byteLength;
      if (size > responseLimit) return null;
      content += decoder.decode(value, {stream: true});
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// The isolated harness owns send and supplies synthetic credentials.
// This adapter does not dispatch automatically or retry an ambiguous outcome.
export function createHostedPilotTransportReview({mode, send, checkoutOrigin} = {}) {
  const checkout = new URL(checkoutOrigin);
  if (mode !== 'isolated-review' || typeof send !== 'function' ||
      checkout.protocol !== 'https:' || checkout.origin !== checkoutOrigin) {
    throw new TypeError('Isolated DANA transport configuration required');
  }

  return async function requestOrder(prepared, expectedReference) {
    if (prepared?.path !== createOrderPath || prepared.method !== 'POST' ||
        prepared.networkEnabled !== false || prepared.authorization !== 'not_granted' ||
        typeof expectedReference !== 'string' || !providerReference.test(expectedReference)) {
      return {result: 'review_required'};
    }
    try {
      const requestBody = JSON.parse(prepared.body);
      if (requestBody?.partnerReferenceNo !== expectedReference) return {result: 'review_required'};

      const response = await send(gateway + createOrderPath, {
        method: 'POST',
        headers: prepared.headers,
        body: prepared.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });
      if (response.status >= 300 && response.status < 400) return {result: 'uncertain'};
      const data = await readJson(response);
      const code = data?.responseCode;
      if (rejectionCodes.has(code) && Number(code.slice(0, 3)) === response.status) {
        return {result: 'rejected', code};
      }
      if (response.status !== 200 || code !== '2005400' || data.partnerReferenceNo !== expectedReference ||
          typeof data.referenceNo !== 'string' || !providerReference.test(data.referenceNo) ||
          typeof data.webRedirectUrl !== 'string' || data.webRedirectUrl.length > 2048) {
        return {result: 'uncertain'};
      }

      const url = new URL(data.webRedirectUrl);
      if (url.origin !== checkout.origin || url.username || url.password || url.hash) return {result: 'uncertain'};
      return {result: 'reference_observed', providerReference: data.referenceNo, checkoutUrl: url.href};
    } catch {
      return {result: 'uncertain'};
    }
  };
}
