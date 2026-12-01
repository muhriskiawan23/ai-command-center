import test from "node:test";
import assert from "node:assert/strict";
import {createD1} from "./e2e/harness.js";
import {reserveProviderBudget,settleProviderBudget} from "../src/provider-budget-pools.js";
import {settleMeasuredTextUsage} from "../src/provider-usage-receipt.js";
import {withTextInferenceBudget} from "../src/text-inference-budget.js";
import {withTextProviderFailover} from "../src/text-provider-failover.js";
import {DEFAULT_MODEL_ID} from "../src/model-gateway.js";
const day="2026-12-02",counter="test:provider";
const raw={USAGE_SALT:"synthetic-only",BOR_TEXT_PROVIDER_POOLS_ENABLED:"true",BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:"true",
 BOR_WORKERS_TEXT_POOL_USER:"0.05",BOR_WORKERS_TEXT_POOL_GUEST:"0",BOR_WORKERS_TEXT_POOL_OTHER:"0",
 BOR_WORKERS_TEXT_POOL_USER_FIRST_COUNT:"2",BOR_WORKERS_TEXT_POOL_USER_FIRST_USD:"0.01",BOR_WORKERS_TEXT_POOL_USER_ACCOUNT_USD:"0.025",
 BOR_LUNA_TEXT_POOL_USER:"0.05",BOR_LUNA_TEXT_POOL_GUEST:"0",BOR_LUNA_TEXT_POOL_OTHER:"0",
 BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:"2",BOR_LUNA_TEXT_POOL_USER_FIRST_USD:"0.01",BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:"0.025"};
const snapshot=DB=>DB.sqlite.prepare("SELECT day,subject,units FROM daily_usage ORDER BY day,subject").all();
const row=(DB,d,key)=>DB.sqlite.prepare("SELECT units FROM daily_usage WHERE day=? AND subject=?").get(d,key)?.units;
test("settlement releases all charged counters once, on the original day",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());const env={...raw,DB};
 const reserve=(id,d=day)=>reserveProviderBudget(env,d,"workers",counter,10000,50000,"user","user:"+id,true);
 const a=await reserve("a");const b=await reserve("a","2026-12-03");
 assert.equal(a.total,10000);
 const result=await Promise.all([settleProviderBudget(env,a.receipt,2000),settleProviderBudget(env,a.receipt,2000)]);
 assert.deepEqual(result.sort(),[false,true]);
 for(const key of a.receipt.keys)assert.equal(row(DB,day,key),2000);
 assert.equal(row(DB,day,a.receipt.marker),0);
 for(const key of b.receipt.keys)assert.equal(row(DB,"2026-12-03",key),10000);
});
test("unknown usage, invalid receipts, over-bound costs and missing counters never release capacity",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());const env={...raw,DB};
 const a=await reserveProviderBudget(env,day,"workers",counter,10000,50000,"user","user:a",true);
 const receipt={id:"fixture",model:"fixture-model",usage:{prompt_tokens:120,completion_tokens:30,total_tokens:150}};
 const initial=snapshot(DB);
 for(const response of [null,{...receipt,model:"wrong"},{...receipt,usage:{...receipt.usage,total_tokens:149}},{...receipt,usage:{prompt_tokens:121,completion_tokens:30,total_tokens:151}}]){
   assert.equal(await settleMeasuredTextUsage(env,a,response,"fixture-model",120,30,[293000n,2253000n]),false);
   assert.deepEqual(snapshot(DB),initial);
 }
 assert.equal(await settleProviderBudget(env,a.receipt,10001),false);
 assert.equal(await settleProviderBudget(env,a.receipt,0),false);
 DB.sqlite.prepare("DELETE FROM daily_usage WHERE day=? AND subject=?").run(day,a.receipt.keys[1]);
 const corrupt=snapshot(DB);
 assert.equal(await settleProviderBudget(env,a.receipt,100),false);
 assert.deepEqual(snapshot(DB),corrupt);
});
test("measured ordinary Workers and Luna calls settle only when opted in",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const payload={messages:[{role:"user",content:"Synthetic greeting"}],max_tokens:200};
 const usage={prompt_tokens:120,completion_tokens:30,total_tokens:150};
 const env={...raw,DB,BOR_TEXT_AI_DAILY_USD_LIMIT:"0.05",BOR_TEXT_BACKUP_ENABLED:"true",
   BOR_TEXT_BACKUP_API_KEY:"synthetic",BOR_TEXT_BACKUP_DAILY_USD_LIMIT:"0.05",
   AI:{async run(){return {id:"fixture-workers",model:DEFAULT_MODEL_ID,usage,response:"Hello"};}}};
 const worker=withTextInferenceBudget({...env,BOR_WORKERS_TEXT_SETTLEMENT_ENABLED:"true"},"user","user:a");
 assert.equal((await worker.AI.run(DEFAULT_MODEL_ID,payload)).response,"Hello");
 const workersCounter="provider:workers-ai:text:global:micro-usd";
 const rows=()=>snapshot(DB).filter(x=>x.subject===workersCounter);
 assert.equal(rows()[0].units,103);
 const untracked=withTextInferenceBudget(env,"user","user:b");
 await untracked.AI.run(DEFAULT_MODEL_ID,payload);
 assert.ok(rows()[0].units>103*2);
 const luna=withTextProviderFailover({...env,BOR_TEXT_LUNA_PRIMARY:"true",BOR_LUNA_TEXT_SETTLEMENT_ENABLED:"true"},
 async()=>Response.json({id:"fixture-luna",model:"gpt-6-luna",usage,choices:[{message:{content:"Hello"}}]}),"user","user:a");
 assert.equal((await luna.AI.run(DEFAULT_MODEL_ID,payload)).response,"Hello");
 assert.equal(snapshot(DB).find(x=>x.subject==="provider:openai:backup:text:global:micro-usd").units,27);
});
