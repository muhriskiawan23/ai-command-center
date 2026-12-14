import { importDanaMerchantPrivateKey, signDanaSnap, strictMinify } from '../../../src/dana-snap-signature.js';

const origin = 'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const path = '/payment-gateway/v1.0/debit/status.htm';
const url = 'https://api.sandbox.dana.id' + path;
const validId = (x, max) => typeof x === 'string' && x.length <= max && /^[A-Za-z0-9._-]+$/.test(x);
const confirmed = result => result?.success === true && result.meta?.changes === 1;

async function readBounded(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('missing response');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let n = 0, body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return strictMinify(body + decoder.decode()).parsed;
      n += value.byteLength;
      if (n > 65536) {
        void reader.cancel().catch(() => {});
        throw Error('oversize response');
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export async function lookupAmbiguousOrder(env, { send = fetch, clock = Date.now } = {}) {
  const db = env.DANA_SANDBOX_DB, run = env.DANA_LOOKUP_RUN_ID;
  const end = Number(env.DANA_LOOKUP_EXPIRES_MS), now = clock();
  if (env.DANA_SANDBOX_ENVIRONMENT !== 'sandbox' || !validId(run, 64) || !db?.prepare ||
      !Number.isSafeInteger(end) || end <= now || end - now > 900000) return 'blocked';
  const order = await db.prepare(`SELECT c.reference FROM dana_uat_case_v1 c JOIN dana_uat_run_v1 r ON r.run_id=c.run_id
    WHERE r.run_id=? AND r.state='review' AND c.seq=1 AND c.name='CreateOrderRedirect' AND c.state='review'`).bind(run).first();
  if (!validId(order?.reference, 25)) return 'blocked';

  const merchant = env.DANA_SANDBOX_MERCHANT_ID, client = env.DANA_SANDBOX_CLIENT_ID, channel = env.DANA_SANDBOX_CHANNEL_ID;
  if (!validId(merchant, 64) || !validId(client, 36) || !validId(channel, 5)) return 'blocked';
  const rawKey = env.DANA_SANDBOX_PRIVATE_KEY?.trim();
  if (!rawKey || rawKey.length > 4096) return 'blocked';
  const pem = rawKey.startsWith('-----BEGIN ') ? rawKey : '-----BEGIN PRIVATE KEY-----\n' + rawKey + '\n-----END PRIVATE KEY-----';
  const key = await importDanaMerchantPrivateKey(pem);
  const body = JSON.stringify({ originalPartnerReferenceNo: order.reference, serviceCode: '54', merchantId: merchant });
  const at = clock();
  if (at >= end) return 'blocked';
  const timestamp = new Date(at + 25200000).toISOString().slice(0, 19) + '+07:00';
  const signature = await signDanaSnap({ key, path, rawBody: body, timestamp });

  const claim = await db.prepare("INSERT INTO dana_uat_lookup_v1(id,run_id,state) VALUES(1,?,'claimed') ON CONFLICT(id) DO NOTHING").bind(run).run();
  if (!confirmed(claim)) return 'blocked';
  const row = await db.prepare('SELECT run_id,state FROM dana_uat_lookup_v1 WHERE id=1').first();
  if (row?.run_id !== run || row.state !== 'claimed') return 'blocked';
  let state = 'review', status = null, code = null, payment = null;
  try {
    const remaining = end - clock();
    if (remaining <= 0) throw Error('expired');
    const response = await send(url, {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(Math.min(8000, remaining)),
      headers: {'Content-Type':'application/json', Accept:'application/json', 'X-TIMESTAMP':timestamp,
        'X-SIGNATURE':signature, 'X-PARTNER-ID':client, 'X-EXTERNAL-ID':crypto.randomUUID(), 'CHANNEL-ID':channel, ORIGIN:origin},
    });
    if (response.url !== url || response.redirected) throw Error('unexpected response target');
    status = response.status;
    if (status >= 300 && status < 400) throw Error('unexpected redirect');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '')) throw Error('unexpected response type');
    const data = await readBounded(response);
    if (typeof data.responseCode === 'string' && /^\d{7}$/.test(data.responseCode)) code = data.responseCode;
    if (status === 404 && code === '4045501') state = 'not_found';
    if (status === 200 && code === '2005500' && data.originalPartnerReferenceNo === order.reference &&
        data.serviceCode === '54' && ['00', '01', '02', '05', '07'].includes(data.latestTransactionStatus)) {
      payment = data.latestTransactionStatus;
      state = payment === '07' ? 'not_found' : 'found';
    }
  } catch { /* Retain only normalized evidence. */ }
  const done = await db.prepare("UPDATE dana_uat_lookup_v1 SET state=?,http_status=?,response_code=?,payment_status=? WHERE id=1 AND run_id=? AND state='claimed'").bind(state,status,code,payment,run).run();
  return confirmed(done) ? state : 'review';
}

export default {
  fetch() { return new Response(null, { status: 404 }); },
  async scheduled(controller, env) {
    if (controller?.cron !== '* * * * *' || typeof controller.noRetry !== 'function') return;
    controller.noRetry();
    try { await lookupAmbiguousOrder(env); } catch { /* No automatic retry of a claimed lookup. */ }
  },
};
