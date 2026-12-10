import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/dana-sandbox-worker.js';
const DANA_SANDBOX_ORIGIN='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const request = (path, init) => worker.fetch(new Request(DANA_SANDBOX_ORIGIN + path, init));
test('health is explicit about disabled payment and binding', async () => {
  const r=await request('/health');
  assert.equal(r.status,200);
  assert.deepEqual(await r.json(),{service:'dana-sandbox',phase:'onboarding',paymentEnabled:false,bindingEnabled:false});
  assert.equal(r.headers.get('cache-control'),'no-store');
});
test('all notifications fail closed even when claiming success', async () => {
  for(const body of ['{}','not json',JSON.stringify({latestTransactionStatus:'00',amount:{value:'10000.00',currency:'IDR'}})]) {
    const r=await request('/v1.0/debit/notify',{method:'POST',body});
    assert.equal(r.status,503);
    assert.doesNotMatch(await r.text(),/2005600/);
  }
});
test('binding redirect neither exchanges nor reflects authorization data', async () => {
  const r=await request('/v1.0/auth/redirect?authCode=synthetic-marker&state=synthetic-state');
  assert.equal(r.status,403);
  assert.equal(r.headers.get('location'),null);
  assert.doesNotMatch(await r.text(),/synthetic-/);
  assert.equal(r.headers.get('referrer-policy'),'no-referrer');
});
test('checkout return cannot establish payment or redirect externally', async () => {
  const r=await request('/checkout/return?status=SUCCESS&next=https://example.invalid');
  assert.equal(r.status,200);
  assert.match(await r.text(),/not been verified/);
  assert.equal(r.headers.get('location'),null);
});
test('unexpected methods rejected with allow header', async () => {
  for(const [path,method,allow] of [['/health','POST','GET'],['/v1.0/debit/notify','GET','POST'],['/v1.0/auth/redirect','POST','GET'],['/checkout/return','POST','GET']]){
    const r=await request(path,{method});
    assert.equal(r.status,405);
    assert.equal(r.headers.get('allow'),allow);
  }
});
test('unknown paths and wrong origins rejected', async () => {
  assert.equal((await request('/api/billing-sandbox/callback')).status,404);
  assert.equal((await worker.fetch(new Request('https://example.invalid/health'))).status,404);
});
test('response security policy on every route, no cookies', async () => {
  for(const path of ['/health','/v1.0/debit/notify','/v1.0/auth/redirect','/checkout/return','/unknown']){
    const r=await request(path);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.headers.get('referrer-policy'),'no-referrer');
    assert.equal(r.headers.get('x-content-type-options'),'nosniff');
    assert.equal(r.headers.get('set-cookie'),null);
    assert.match(r.headers.get('content-security-policy'),/default-src 'none'/);
  }
});
