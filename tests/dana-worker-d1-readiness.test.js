import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import worker from '../src/dana-sandbox-worker.js';
const DANA_SANDBOX_ORIGIN='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const token=randomBytes(32).toString('hex');
const hash=createHash('sha256').update(token).digest('hex');
const path='/internal/d1-readiness';
function fixture(row={invoice_ok:1,attempt_ok:1,evidence_ok:1,dispatch_fence_ok:1},fail=false){
 let reads=0;
 const env={DANA_SANDBOX_QA_TOKEN_SHA256:hash,DANA_SANDBOX_DB:{prepare(sql){
  reads++;assert.match(sql,/^SELECT EXISTS/);assert.doesNotMatch(sql,/\b(UPDATE|DELETE|INSERT)\b/i);
  return{bind(...args){assert.equal(args[0],'SYNTH-QA-INVOICE-A');assert.equal(args.length,7);return{first:async()=>{if(fail)throw Error('sensitive-db-error');return row;}};}};
 }}};
 return{env,reads:()=>reads};
}
const request=(env,{url=path,method='GET',auth='Bearer '+token}={})=>worker.fetch(new Request(DANA_SANDBOX_ORIGIN+url,{method,headers:{authorization:auth}}),env);
test('QA disabled by default and rejects invalid token, method, query without any DB access',async()=>{
 const f=fixture();
 for(const [env,opts] of [[{...f.env,DANA_SANDBOX_QA_TOKEN_SHA256:undefined},{}],[f.env,{auth:'Bearer '+randomBytes(32).toString('hex')}],[f.env,{auth:''}],[f.env,{url:path+'?sql=SELECT'}],[f.env,{method:'POST'}]]){
  const r=await request(env,opts);assert.equal(r.status,404);assert.equal(r.headers.get('cache-control'),'no-store');
 }
 assert.equal(f.reads(),0);
});
test('authorized read-only fixed probe returns only redacted boolean status',async()=>{
 const f=fixture();const r=await request(f.env);assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{ready:true,synthetic:true,paymentEnabled:false});assert.equal(f.reads(),1);
});
test('wrong schema or missing evidence fails closed without raw DB data',async()=>{
 for(const f of [fixture({invoice_ok:1,attempt_ok:0,evidence_ok:1,dispatch_fence_ok:1}),fixture({invoice_ok:1,attempt_ok:1,evidence_ok:1,dispatch_fence_ok:0}),fixture(undefined,true)]){
  const r=await request(f.env);assert.equal(r.status,503);assert.deepEqual(await r.json(),{ready:false,synthetic:true,paymentEnabled:false});assert.equal(f.reads(),1);
 }
 const r=await request({DANA_SANDBOX_QA_TOKEN_SHA256:hash});assert.equal(r.status,503);
});
test('public payment/health paths cannot read D1 even with QA credentials',async()=>{
 const f=fixture();
 for(const [url,method,status] of [['/health','GET',200],['/v1.0/debit/notify','POST',503],['/v1.0/auth/redirect','GET',403],['/checkout/return','GET',200]]){
  const r=await request(f.env,{url,method});assert.equal(r.status,status);
 }
 assert.equal(f.reads(),0);
});
