import {verifyDanaProductionNotify} from './dana-production-notify-signature.js';

const endpoint = 'https://app.getborai.com/v1.0/debit/notify';
const headers = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'};

export function createHostedPilotNotify({providerKey, partnerId, merchantId, amountIdr, journal, clock = Date.now} = {}) {
  if (!Number.isSafeInteger(amountIdr) || amountIdr < 1 || amountIdr > 50000 ||
      typeof journal?.record !== 'function' || typeof clock !== 'function') {
    throw new TypeError('Bound hosted pilot journal required');
  }

  return Object.freeze({async fetch(request) {
    if (request.url !== endpoint || request.method !== 'POST') return new Response(null, {status: 404, headers});
    const nowMs = clock();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs >= 253402275600000) {
      return new Response(null, {status: 503, headers});
    }
    const notice = await verifyDanaProductionNotify({
      request, providerKey, partnerId, merchantId, environment: 'production', nowMs,
    });
    let recorded = false;
    if (notice.authenticated && notice.status === '00' && notice.amount === amountIdr + '.00' && notice.currency === 'IDR') {
      try {
        const evidence = await journal.record(notice);
        recorded = evidence?.result === 'paid_evidence_recorded' &&
          evidence.authorization === 'not_granted' && evidence.commercialEntitlement === false;
      } catch {
        // Leave the callback pending if validation or the D1 write is uncertain.
      }
    }
    return new Response(JSON.stringify({
      responseCode: recorded ? '2005600' : '5005601',
      responseMessage: recorded ? 'Successful' : 'Internal Server Error',
    }), {
      status: recorded ? 200 : 500,
      headers: {...headers, 'x-timestamp': new Date(nowMs + 25200000).toISOString().slice(0, 19) + '+07:00'},
    });
  }});
}
