import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveShadowSubject,handleBillingShadowAccountRequest} from '../src/billing-account-shadow.js';
const a='123456789012345678901',b='234567890123456789012',pepper='synthetic-billing-shadow-pepper-fixture-only';
const req=()=>new Request('https://example.test/api/billing/account');
function fixture(onRead=()=>{}){
 const keys=[],subjects=[];
 const shadow={prepare(sql){
  if(sql.includes('billing_shadow_attestation'))return {first:async()=>({service:'bor-billing-shadow-readonly',database_name:'bor-ai-billing-shadow',schema_version:1})};
  if(!sql.includes('WHERE subject_hash=?'))throw Error('unexpected query');
  return {bind(subject){subjects.push(subject);return {async first(){onRead();return {status:'blocked'};}};}};
 }};
 const env={BOR_BILLING_SHADOW_ENABLED:'true',BOR_BILLING_SHADOW_D1_NAME:'bor-ai-billing-shadow',BOR_BILLING_SHADOW_PEPPER:pepper,BILLING_SHADOW_DB:shadow,DB:{},CHAT_LIMITER:{async limit({key}){keys.push(key);return {success:true};}}};
 return {env,keys,subjects};
}
test('stable session returns only read-only account status',async()=>{
 const f=fixture();let checks=0;
 const r=await handleBillingShadowAccountRequest(req(),f.env,{getSession:async()=>{checks++;return {id:a};}});
 assert.equal(r.status,200);assert.equal(checks,3);
 const body=await r.json();assert.equal(body.accountStatus,'blocked');assert.equal(body.credits,null);assert.equal(body.commercialEntitlement,false);
 assert.equal(f.subjects[0],await deriveShadowSubject(a,pepper));
});
test('revoked or replaced session after query suppresses account status',async()=>{
 for(const next of [null,{id:b}]){
  let current={id:a};const f=fixture(()=>{current=next;});
  const r=await handleBillingShadowAccountRequest(req(),f.env,{getSession:async()=>current});
  assert.equal(r.status,401);assert.equal((await r.json()).accountStatus,undefined);
  assert.equal(f.subjects[0],await deriveShadowSubject(a,pepper));
 }
});
test('in-place subject mutation cannot switch scope or expose original status',async()=>{
 const actor={id:a};const f=fixture();f.env.CHAT_LIMITER={async limit(){actor.id=b;return {success:true};}};
 const r=await handleBillingShadowAccountRequest(req(),f.env,{getSession:async()=>actor});
 assert.equal(r.status,401);assert.equal((await r.json()).accountStatus,undefined);assert.equal(f.subjects.length,0);
});
test('second session lookup failure suppresses status and private error details',async()=>{
 let calls=0;const f=fixture();
 const r=await handleBillingShadowAccountRequest(req(),f.env,{getSession:async()=>{if(++calls===1)return {id:a};throw Error('fixture private session failure');}});
 assert.equal(r.status,503);const body=await r.json();assert.equal(body.accountStatus,undefined);assert.equal(body.error,'billing_shadow_unavailable');assert.equal(r.headers.get('Cache-Control').includes('no-store'),true);
});

test('session revoked during limiter cannot reach shadow attestation or tenant lookup',async()=>{
 let current={id:a},reads=0;
 const f=fixture();const original=f.env.BILLING_SHADOW_DB;
 f.env.BILLING_SHADOW_DB={prepare(sql){reads++;return original.prepare(sql);}};
 f.env.CHAT_LIMITER={async limit(){current=null;return {success:true};}};
 const r=await handleBillingShadowAccountRequest(req(),f.env,{getSession:async()=>current});
 assert.equal(r.status,401);assert.equal(reads,0);
 assert.equal((await r.json()).accountStatus,undefined);
});
