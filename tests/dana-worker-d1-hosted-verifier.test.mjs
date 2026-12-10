import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes,createHash } from 'node:crypto';
import worker from '../src/dana-sandbox-worker.js';
import { verifyHosted, verifyDisabledCallbacks } from '../scripts/prove-dana-worker-d1-hosted.mjs';

const token=randomBytes(32).toString('hex');
const env={DANA_SANDBOX_QA_TOKEN_SHA256:createHash('sha256').update(token).digest('hex'),DANA_SANDBOX_DB:{prepare(){return{bind(){return{first:async()=>({invoice_ok:1,attempt_ok:1,evidence_ok:1,dispatch_fence_ok:1})}}}}}};
function fixture(bindings={}){
  let calls=0;
  return {count:()=>calls,fetcher:async(url,init)=>{
    calls++;
    assert.equal(new URL(url).origin,'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev');
    assert.equal(init.redirect,'error');assert.equal(init.method,'GET');
    assert.equal(new URL(url).searchParams.has('token'),false);
    return worker.fetch(new Request(url,init),bindings);
  }};
}
test('public verifier uses three safe requests and no real network',async()=>{
  const f=fixture();
  assert.deepEqual(await verifyHosted({fetcher:f.fetcher}),{publicHealth:true,unauthenticatedDenied:true,invalidTokenDenied:true,authenticatedD1:false,queryRejected:false,paymentEnabled:false});
  assert.equal(f.count(),3);
});
test('authenticated verifier checks synthetic D1 and query denial',async()=>{
  const f=fixture(env);
  assert.equal((await verifyHosted({fetcher:f.fetcher,token,authenticated:true})).authenticatedD1,true);
  assert.equal(f.count(),5);
});
test('missing token rejects before any request',async()=>{
  const f=fixture(env);
  await assert.rejects(verifyHosted({fetcher:f.fetcher,authenticated:true}),/Missing ephemeral QA token/);
  assert.equal(f.count(),0);
});
test('unexpected health or unauthorized acceptance fails closed',async()=>{
  await assert.rejects(verifyHosted({fetcher:async()=>new Response(JSON.stringify({paymentEnabled:true}),{headers:{'cache-control':'no-store'}})}),/Unexpected health state/);
  const f=fixture();
  await assert.rejects(verifyHosted({fetcher:f.fetcher,token,authenticated:true}),/Authenticated QA status/);
});

test('disabled callbacks remain fail closed using local Worker fixture',async()=>{
  let calls=0;
  const fetcher=async(url,init)=>{
    calls++;
    assert.equal(new URL(url).origin,'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev');
    assert.equal(init.redirect,'error');
    assert.equal(new Headers(init.headers).has('authorization'),false);
    if(init.method==='POST') assert.equal(init.body,'{}');
    return worker.fetch(new Request(url,init),{});
  };
  assert.deepEqual(await verifyDisabledCallbacks({fetcher}),{unsignedNotifyDenied:true,accountBindingDenied:true,checkoutReturnUnverified:true,paymentEnabled:false});
  assert.equal(calls,3);
});
test('callback verifier rejects unexpected acceptance',async()=>{
  await assert.rejects(verifyDisabledCallbacks({fetcher:async()=>new Response('OK',{status:200,headers:{'cache-control':'no-store'}})}),/Callback status/);
});
test('missing or invalid dispatch fence cannot pass authenticated verification',async()=>{
  for(const fence of [undefined,0,'1']){
    const f=fixture({...env,DANA_SANDBOX_DB:{prepare(){return{bind(){return{first:async()=>({invoice_ok:1,attempt_ok:1,evidence_ok:1,dispatch_fence_ok:fence})}}}}}});
    await assert.rejects(verifyHosted({fetcher:f.fetcher,token,authenticated:true}),/Authenticated QA status/);
  }
});
