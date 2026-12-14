import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createHostedPilotPaidReview} from '../src/dana-hosted-pilot-paid-review.js';
import {createDanaProductionNotifyReceiver} from '../src/dana-production-notify-receiver.js';
import {createHostedPilotNotify} from '../src/dana-hosted-pilot-notify.js';
import {importDanaProviderPublicKey} from '../src/dana-production-notify-signature.js';

const start = Date.parse('2026-12-11T16:00:00+07:00');
const amount = {value: '1000.00', currency: 'IDR'};
const notice = {
  authenticated: true, authorization: 'not_granted', requiresAuthoritativeQuery: true,
  merchantId: 'merchant', orderId: 'pilot', providerReference: 'dana', amount: amount.value, currency: 'IDR', status: '00',
};

function setup(t, {outcome = 'reference_observed', overrides = {}, writeFails = false} = {}) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec('PRAGMA foreign_keys = ON');
  for (const name of ['dana-pilot-reservation', 'dana-pilot-dispatch-fence', 'dana-pilot-paid-evidence']) {
    sql.exec(readFileSync(new URL('../evaluation/' + name + '.sql', import.meta.url), 'utf8'));
  }
  sql.prepare('INSERT INTO dana_pilot_reservation VALUES (?,?,?,?,?,?,?,?)')
    .run('merchant', 'founder', 'pilot', 'approval', 1000, start, 'hosted', 'pilot_only');
  sql.prepare('INSERT INTO dana_pilot_dispatch VALUES (?,?,?,?)').run('pilot', 'external', 'a'.repeat(64), start + 1000);
  sql.prepare('INSERT INTO dana_pilot_dispatch_observation VALUES (?,?,?,?)')
    .run('pilot', outcome, outcome === 'reference_observed' ? 'dana' : null, start + 2000);

  const db = {prepare(statement) {
    return {bind(...args) {
      return {
        async first() { return sql.prepare(statement).get(...args) ?? null; },
        async run() {
          if (writeFails) return {success: false, meta: {changes: 1}};
          return {success: true, meta: {changes: Number(sql.prepare(statement).run(...args).changes)}};
        },
      };
    }};
  }};
  let queryCount = 0;
  const options = {
    mode: 'isolated-review', merchantId: 'merchant', db, clock: () => start + 5000,
    async queryPayment(scope) {
      queryCount++;
      assert.deepEqual(scope, {merchantId: 'merchant', orderId: 'pilot', providerReference: 'dana'});
      return {httpStatus: 200, payload: {
        responseCode: '2005500', serviceCode: '54', latestTransactionStatus: '00',
        originalPartnerReferenceNo: 'pilot', originalReferenceNo: 'dana',
        amount, transAmount: amount, paidTime: '2026-12-11T16:00:03+07:00', ...overrides,
      }};
    },
  };
  return {sql, options, queries: () => queryCount, rowCount: () => sql.prepare('SELECT count(*) AS count FROM dana_pilot_paid_evidence').get().count};
}

test('matching final status records Rp1,000 once without authorizing commercial entitlements', async t => {
  const {options, queries, rowCount, sql} = setup(t);
  const pilot = createHostedPilotPaidReview(options);
  const verdict = {result: 'paid_evidence_recorded', authorization: 'not_granted', commercialEntitlement: false};
  assert.deepEqual(await pilot.record(notice), verdict);
  assert.deepEqual(await pilot.record(notice), verdict);
  assert.equal(queries(), 1);
  assert.equal(rowCount(), 1);
  assert.equal(sql.prepare('SELECT amount_idr FROM dana_pilot_paid_evidence').get().amount_idr, 1000);
  assert.throws(() => sql.exec('DELETE FROM dana_pilot_paid_evidence'), /immutable/);
  assert.throws(() => sql.exec('INSERT OR REPLACE INTO dana_pilot_paid_evidence SELECT * FROM dana_pilot_paid_evidence'), /already recorded/);
});

test('invalid signature, mismatched amount, and uncertain dispatch skip Query Payment', async t => {
  const s = setup(t);
  const pilot = createHostedPilotPaidReview(s.options);
  for (const input of [{...notice, authenticated: false}, {...notice, amount: '1001.00'}, {...notice, merchantId: 'other'}]) {
    assert.equal((await pilot.record(input)).result, 'review_required');
  }
  assert.equal(s.queries(), 0);
  const uncertain = setup(t, {outcome: 'uncertain'});
  assert.equal((await createHostedPilotPaidReview(uncertain.options).record(notice)).result, 'review_required');
  assert.equal(uncertain.queries(), 0);
});

test('non-final Query Payment, mismatch and out-of-window payment do not write', async t => {
  for (const overrides of [
    {latestTransactionStatus: '02'}, {originalReferenceNo: 'other'},
    {amount: {...amount, currency: 'USD'}}, {transAmount: {...amount, value: '1001.00'}},
    {paidTime: '2026-12-11T16:15:00+07:00'},
  ]) {
    const {options, rowCount} = setup(t, {overrides});
    assert.equal((await createHostedPilotPaidReview(options).record(notice)).result, 'review_required');
    assert.equal(rowCount(), 0);
  }
});

test('concurrent notices retain one row and unsuccessful D1 writes stay under review', async t => {
  const s = setup(t);
  const pilot = createHostedPilotPaidReview(s.options);
  const results = await Promise.all([pilot.record(notice), pilot.record(notice)]);
  assert.ok(results.every(verdict => verdict.result === 'paid_evidence_recorded'));
  assert.equal(s.rowCount(), 1);
  const failing = setup(t, {writeFails: true});
  assert.equal((await createHostedPilotPaidReview(failing.options).record(notice)).result, 'review_required');
  assert.equal(failing.rowCount(), 0);
  assert.throws(() => createHostedPilotPaidReview({...s.options, mode: 'production'}), /isolated/i);
});

test('DANA balance Finish Notify fixture reaches the isolated founder pilot journal without an ACK', async t => {
  const s = setup(t);
  const pilot = createHostedPilotPaidReview(s.options);
  const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
  const providerKey = await importDanaProviderPublicKey(publicKey.export({type: 'spki', format: 'pem'}).toString());
  const receiver = createDanaProductionNotifyReceiver({
    providerKey, partnerId: 'partner', merchantId: notice.merchantId,
    reconciler: {reconcile: pilot.record}, clock: () => start + 5000,
  });
  const env = {DANA_PRODUCTION_NOTIFY_MODE: 'reconcile-review', DANA_ENVIRONMENT: 'production'};
  const path = '/v1.0/debit/notify';
  const timestamp = '2026-12-11T16:00:05+07:00';
  const paidTime = '2026-12-11T16:00:03+07:00';
  const body = JSON.stringify({
    originalPartnerReferenceNo: notice.orderId, originalReferenceNo: notice.providerReference,
    originalExternalId: 'external', merchantId: notice.merchantId, amount,
    latestTransactionStatus: '00', transactionStatusDesc: 'Success',
    createdTime: '2026-12-11T16:00:01+07:00', finishedTime: paidTime,
    externalStoreId: 'STOREID123',
    additionalInfo: {
      paymentInfo: {
        cashierRequestId: 'CASHIER20240701', paidTime,
        payOptionInfos: [{
          payMethod: 'BALANCE', payOption: 'NETWORK_PAY_DANA',
          payAmount: amount, transAmount: amount, chargeAmount: {value: '0.00', currency: 'IDR'},
        }],
      },
      shopInfo: {externalShopId: 'STOREID123'},
    },
  });
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const signingInput = Buffer.from(['POST', path, bodyHash, timestamp].join(':'));
  const signature = sign('sha256', signingInput, privateKey).toString('base64');
  const makeRequest = (payload, callbackSignature = signature) => new Request('https://app.getborai.com' + path, {
    method: 'POST', body: payload, headers: {
      'Content-Type': 'application/json', 'X-TIMESTAMP': timestamp, 'X-SIGNATURE': callbackSignature,
      'X-PARTNER-ID': 'partner', 'X-EXTERNAL-ID': 'pilot-notify', 'CHANNEL-ID': '95221',
    },
  });
  const send = (payload, callbackSignature) => receiver.fetch(makeRequest(payload, callbackSignature), env);

  const modified = await send(body.replace('1000.00', '1001.00'));
  assert.equal(modified.status, 500);
  assert.equal(s.rowCount(), 0);
  assert.equal(s.queries(), 0);

  const merchantKey = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey;
  const merchantSignature = sign('sha256', signingInput, merchantKey).toString('base64');
  const wrongSigner = await send(body, merchantSignature);
  assert.equal(wrongSigner.status, 500);
  assert.equal(s.rowCount(), 0);
  assert.equal(s.queries(), 0);

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await send(body);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).responseCode, '5005601');
  }
  assert.equal(s.queries(), 1);
  assert.equal(s.rowCount(), 1);

  const candidateState = setup(t);
  const candidate = createHostedPilotNotify({
    providerKey, partnerId: 'partner', merchantId: notice.merchantId, amountIdr: 1000,
    journal: createHostedPilotPaidReview(candidateState.options), clock: () => start + 5000,
  });
  assert.equal((await candidate.fetch(makeRequest(body, merchantSignature))).status, 500);
  assert.equal(candidateState.queries(), 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await candidate.fetch(makeRequest(body));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).responseCode, '2005600');
  }
  assert.equal(candidateState.queries(), 1);
  assert.equal(candidateState.rowCount(), 1);

  const failedWrite = setup(t, {writeFails: true});
  const failedCandidate = createHostedPilotNotify({
    providerKey, partnerId: 'partner', merchantId: notice.merchantId, amountIdr: 1000,
    journal: createHostedPilotPaidReview(failedWrite.options), clock: () => start + 5000,
  });
  const failedResponse = await failedCandidate.fetch(makeRequest(body));
  assert.equal(failedResponse.status, 500);
  assert.equal((await failedResponse.json()).responseCode, '5005601');
  assert.equal(failedWrite.rowCount(), 0);
});
