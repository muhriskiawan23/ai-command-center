import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTextUsageReceipt } from "../evaluation/provider-usage-receipt.js";
const model = "fixture-model";
const receipt = { id: "fixture-1", model, usage: {prompt_tokens: 120, completion_tokens: 30, total_tokens: 150} };
test("complete measured text receipt is normalized without changing a budget", () => {
  assert.deepEqual(normalizeTextUsageReceipt(receipt, model), {requestId:"fixture-1", model, inputTokens:120, outputTokens:30,totalTokens:150});
});
test("unknown, malformed, mismatched and unsafe token receipts are rejected", () => {
  for (const value of [null, {...receipt, id:""}, {...receipt, model:"different"}, {...receipt, usage:undefined},
    {...receipt, usage:{...receipt.usage,total_tokens:149}}, {...receipt, usage:{...receipt.usage,prompt_tokens:"120"}},
    {...receipt, usage:{prompt_tokens:0, completion_tokens:0,total_tokens:0}},
    {...receipt, usage:{prompt_tokens:1,completion_tokens:-1,total_tokens:0}},
    {...receipt, usage:{prompt_tokens:Number.MAX_SAFE_INTEGER,completion_tokens:1,total_tokens:Number.MAX_SAFE_INTEGER}}]) {
    assert.equal(normalizeTextUsageReceipt(value, model), null);
  }
});

import { settleMeasuredTextUsage } from '../src/provider-usage-receipt.js';
import { reserveProviderBudget } from '../src/provider-budget-pools.js';
import { createD1 } from './e2e/harness.js';
test('actual receipt parser denies unpriced usage in every detail level and preserves zero-valued details',()=>{
 for(const field of ['audio_tokens','image_tokens','video_units','speech_tokens']){
  for(const usage of [{...receipt.usage,[field]:1},{...receipt.usage,prompt_tokens_details:{[field]:1}},
   {...receipt.usage,completion_tokens_details:{[field]:'0'}}]){
   assert.equal(normalizeTextUsageReceipt({...receipt,usage},model),null);
  }
 }
 assert.equal(normalizeTextUsageReceipt({...receipt,usage:{...receipt.usage,prompt_tokens_details:[]}},model),null);
 assert.equal(normalizeTextUsageReceipt({...receipt,usage:{prompt_tokens:1000000001,completion_tokens:1,total_tokens:1000000002}},model),null);
 assert.deepEqual(normalizeTextUsageReceipt({...receipt,usage:{...receipt.usage,prompt_tokens_details:{audio_tokens:0,cached_tokens:100}}},model),
  {requestId:'fixture-1',model,inputTokens:120,outputTokens:30,totalTokens:150});
});
test('actual provider budget retains every counter and marker for unpriced receipt, valid measured receipt releases once',async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const env={DB,BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_LUNA_TEXT_POOL_GUEST:'0.01',
 BOR_LUNA_TEXT_POOL_USER:'0.02',BOR_LUNA_TEXT_POOL_OTHER:'0.01'};
 const reserved=await reserveProviderBudget(env,'2026-12-08','luna','fixture:receipt',1000,40000,'user',null,true);
 assert.ok(reserved?.receipt);
 const snapshot=()=>DB.sqlite.prepare('SELECT subject,units FROM daily_usage ORDER BY subject').all();
 const before=snapshot();
 const settle=r=>settleMeasuredTextUsage(env,reserved,r,model,1000,1000,[1000000n,1000000n]);
 assert.equal(await settle({...receipt,usage:{...receipt.usage,completion_tokens_details:{audio_tokens:1}}}),false);
 assert.deepEqual(snapshot(),before);
 assert.equal(await settle(receipt),true);
 assert.equal(await settle(receipt),false);
 assert.equal(snapshot().find(x=>x.subject==='fixture:receipt').units,150);
 assert.equal(snapshot().find(x=>x.subject===reserved.receipt.marker).units,0);
});
