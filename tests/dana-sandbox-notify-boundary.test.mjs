import test from 'node:test';
import assert from 'node:assert/strict';
import {createDanaNotifyBoundary} from '../src/dana-sandbox-notify-boundary.js';
const url='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/v1.0/debit/notify';
const post=(u=url)=>new Request(u,{method:'POST',body:'{}'});
const db={prepare(){throw Error('not used in boundary');}};
const env={DANA_SANDBOX_NOTIFY_ENABLE:'observe-only',DANA_SANDBOX_ENVIRONMENT:'sandbox',DANA_SANDBOX_DB:db};
function setup(observe=async()=>({result:'matched_paid_candidate'})){
 let observed=0,delegated=0;
 const worker=createDanaNotifyBoundary({base:{fetch(){delegated++;return new Response('disabled',{status:503});}},observe:async(...args)=>{observed++;return observe(...args);},clock:()=>Date.parse('2026-12-10T05:00:00+07:00')});
 return {worker,counts:()=>[observed,delegated]};
}
test('disabled and non-sandbox environments delegate without observation',async()=>{const f=setup();for(const e of [{},{...env,DANA_SANDBOX_NOTIFY_ENABLE:'false'},{...env,DANA_SANDBOX_ENVIRONMENT:'production'}])assert.equal((await f.worker.fetch(post(),e)).status,503);assert.deepEqual(f.counts(),[0,3]);});
test('wrong method, origin and path stay with base',async()=>{const f=setup();for(const r of [new Request(url),post('https://example.com/v1.0/debit/notify'),post(url+'/other')])assert.equal((await f.worker.fetch(r,env)).status,503);assert.deepEqual(f.counts(),[0,3]);});
test('query string and missing or aliased database never invoke observation',async()=>{const f=setup();assert.equal((await f.worker.fetch(post(url+'?x=1'),env)).status,500);for(const e of [{...env,DANA_SANDBOX_DB:null},...['DB','BILLING_DB','BILLING_SHADOW_DB','COMPANY_FINANCE_FIXTURE_DB'].map(k=>({...env,[k]:db}))])assert.equal((await f.worker.fetch(post(),e)).status,500);assert.deepEqual(f.counts(),[0,0]);});
test('valid route delegates exact request and env and never acknowledges paid candidate',async()=>{const req=post();const f=setup(async(r,e)=>{assert.equal(r,req);assert.equal(e,env);return {result:'matched_paid_candidate'};});const r=await f.worker.fetch(req,env);assert.equal(r.status,500);assert.deepEqual(await r.json(),{responseCode:'5005601',responseMessage:'Internal Server Error'});assert.equal(r.headers.get('x-timestamp'),'2026-12-10T05:00:00+07:00');assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(f.counts(),[1,0]);});
test('errors and arbitrary observation results never escape or authorize settlement',async()=>{for(const observe of [async()=>{throw Error('private details');},async()=>({result:'unverified'}),async()=>({result:'matched_cancelled'})]){const f=setup(observe);const r=await f.worker.fetch(post(),env);assert.equal(r.status,500);assert.deepEqual(await r.json(),{responseCode:'5005601',responseMessage:'Internal Server Error'});assert.deepEqual(f.counts(),[1,0]);}});
