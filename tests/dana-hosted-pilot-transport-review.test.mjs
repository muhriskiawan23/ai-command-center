import assert from 'node:assert/strict';
import test from 'node:test';
import {createHostedPilotTransportReview} from '../src/dana-hosted-pilot-transport-review.js';

const path = '/payment-gateway/v1.0/debit/payment-host-to-host.htm';
const body = JSON.stringify({partnerReferenceNo: 'pilot-one', amount: {value: '1000.00', currency: 'IDR'}});
const request = {path, method: 'POST', body, headers: {'X-SIGNATURE': 'synthetic'}, networkEnabled: false, authorization: 'not_granted'};
const checkoutOrigin = 'https://checkout.example.test';
const success = {responseCode: '2005400', referenceNo: 'dana-one', partnerReferenceNo: 'pilot-one', webRedirectUrl: checkoutOrigin + '/pay'};

function fixture(send) {
  let calls = 0;
  const execute = createHostedPilotTransportReview({mode: 'isolated-review', checkoutOrigin, send: (...args) => {
    calls++;
    return send(...args);
  }});
  return {execute, calls: () => calls};
}

test('sends the signed body unchanged to the official endpoint and accepts the expected checkout origin', async () => {
  const t = fixture((url, init) => {
    assert.equal(url, 'https://api.saas.dana.id' + path);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.body, body);
    assert.equal(init.headers, request.headers);
    return Response.json(success);
  });
  assert.deepEqual(await t.execute(request, 'pilot-one'), {
    result: 'reference_observed', providerReference: 'dana-one', checkoutUrl: success.webRedirectUrl,
  });
  assert.equal(t.calls(), 1);
});

test('mismatched request target or reference prevents a send', async () => {
  const t = fixture(() => assert.fail('must not send'));
  assert.deepEqual(await t.execute({...request, path: '/elsewhere'}, 'pilot-one'), {result: 'review_required'});
  assert.deepEqual(await t.execute(request, 'other'), {result: 'review_required'});
  assert.equal(t.calls(), 0);
});

test('returns a confirmed amount rejection without exposing the provider message', async () => {
  const t = fixture(() => Response.json({responseCode: '4035402', responseMessage: 'internal metadata'}, {status: 403}));
  assert.deepEqual(await t.execute(request, 'pilot-one'), {result: 'rejected', code: '4035402'});
  assert.equal(t.calls(), 1);
});

test('redirects, duplicate conflicts, oversized data, invalid checkout URLs and timeouts are uncertain', async () => {
  for (const send of [
    () => Response.redirect('https://elsewhere.example.test', 302),
    () => Response.json({responseCode: '4045418'}, {status: 404}),
    () => Response.json({...success, partnerReferenceNo: 'another'}),
    () => Response.json({...success, webRedirectUrl: 'https://checkout.example.test.evil.test/pay'}),
    () => Response.json({...success, webRedirectUrl: 'https://person@checkout.example.test/pay'}),
    () => Response.json({...success, padding: 'x'.repeat(17_000)}),
    () => { throw new DOMException('timed out', 'TimeoutError'); },
  ]) {
    const t = fixture(send);
    assert.deepEqual(await t.execute(request, 'pilot-one'), {result: 'uncertain'});
    assert.equal(t.calls(), 1);
  }
});
