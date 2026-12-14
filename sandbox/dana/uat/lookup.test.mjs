import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lookupAmbiguousOrder } from './lookup.mjs';

test('queries only the stored sandbox reference and never reissues the lookup', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const file of ['migration.sql','lookup.sql']) sqlite.exec(readFileSync(new URL(file, import.meta.url), 'utf8'));
  sqlite.exec("INSERT INTO dana_uat_run_v1 VALUES(1,'fixture',1,'review'); INSERT INTO dana_uat_case_v1 VALUES(1,'fixture','CreateOrderRedirect','ORIGINAL','2005400','review',NULL,NULL)");
  const db = { prepare(sql) { return { bind(...args) { return {
    first: async () => sqlite.prepare(sql).get(...args),
    run: async () => ({ success:true,meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}}),
  }; }, first: async () => sqlite.prepare(sql).get() }; } };
  const { privateKey } = generateKeyPairSync('rsa',{modulusLength:2048});
  const now = Date.parse('2026-12-11T02:30:00Z');
  const env = { DANA_SANDBOX_DB:db, DANA_LOOKUP_RUN_ID:'fixture', DANA_LOOKUP_EXPIRES_MS:now+60000,
    DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_MERCHANT_ID:'merchant',DANA_SANDBOX_CLIENT_ID:'client',
    DANA_SANDBOX_CHANNEL_ID:'95221',DANA_SANDBOX_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'}) };
  let count = 0;
  const send = async (url,request) => {
    count++;
    assert.equal(url,'https://api.sandbox.dana.id/payment-gateway/v1.0/debit/status.htm');
    assert.deepEqual(JSON.parse(request.body),{originalPartnerReferenceNo:'ORIGINAL',serviceCode:'54',merchantId:'merchant'});
    assert.equal(request.redirect,'manual');
    assert.ok(request.headers['X-SIGNATURE']);
    const response = Response.json({responseCode:'2005500',originalPartnerReferenceNo:'ORIGINAL',serviceCode:'54',latestTransactionStatus:'01'});
    Object.defineProperty(response,'url',{value:url});
    return response;
  };
  assert.equal(await lookupAmbiguousOrder({...env,DANA_SANDBOX_ENVIRONMENT:'production'},{send,clock:()=>now}),'blocked');
  assert.equal(await lookupAmbiguousOrder(env,{send,clock:()=>now}),'found');
  assert.equal(await lookupAmbiguousOrder(env,{send,clock:()=>now}),'blocked');
  assert.equal(count,1);
  assert.equal(sqlite.prepare('SELECT payment_status FROM dana_uat_lookup_v1').get().payment_status,'01');
});
