import test from "node:test";
import assert from "node:assert/strict";
import {createD1} from "./e2e/harness.js";
import {providerPoolPlan,reserveProviderBudget} from "../src/provider-budget-pools.js";
const day="2026-12-02";
const base={BOR_TEXT_PROVIDER_POOLS_ENABLED:"true",BOR_WORKERS_TEXT_POOL_GUEST:"0.02",BOR_WORKERS_TEXT_POOL_USER:"0.05",BOR_WORKERS_TEXT_POOL_OTHER:"0.03",BOR_LUNA_TEXT_POOL_GUEST:"0.02",BOR_LUNA_TEXT_POOL_USER:"0.05",BOR_LUNA_TEXT_POOL_OTHER:"0.03"};
test("provider caps and disjoint partitions are atomic, even with concurrent attempts",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const env={...base,DB};
 for(const provider of ["workers","luna"]){
  const counter="test:"+provider;
  const take=bucket=>reserveProviderBudget(env,day,provider,counter,10000,100000,bucket);
  const other=await Promise.all(Array.from({length:12},()=>take("other")));
  assert.equal(other.filter(x=>x!==null).length,3);
  const guest=await Promise.all(Array.from({length:12},()=>take("guest")));
  assert.equal(guest.filter(x=>x!==null).length,2);
  const user=await Promise.all(Array.from({length:12},()=>take("user")));
  assert.equal(user.filter(x=>x!==null).length,5);
  assert.equal(DB.sqlite.prepare("SELECT units FROM daily_usage WHERE day=? AND subject=?").get(day,counter).units,100000);
  assert.equal(await take("user"),null);
 }
});
test("existing global spend is never reset and failed admission leaves pool unchanged",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const env={...base,DB},counter="test:workers";
 DB.sqlite.prepare("INSERT INTO daily_usage(day,subject,units,updated_at) VALUES(?,?,?,?)").run(day,counter,95000,1);
 assert.equal(await reserveProviderBudget(env,day,"workers",counter,10000,100000,"guest"),null);
 assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM daily_usage").get().n,1);
 assert.equal(DB.sqlite.prepare("SELECT units FROM daily_usage WHERE subject=?").get(counter).units,95000);
});
test("invalid/missing configuration cannot grant dispatch",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 for(const extra of [{BOR_WORKERS_TEXT_POOL_GUEST:"0.03"},{BOR_WORKERS_TEXT_POOL_GUEST:undefined},{BOR_WORKERS_TEXT_POOL_GUEST:"-1"}]){
  const env={...base,...extra,DB};
  assert.equal(providerPoolPlan(env,"workers",100000),null);
  await assert.rejects(reserveProviderBudget(env,day,"workers","test",1000,100000,"guest"),/provider_pool_unavailable/);
 }
 assert.equal(DB.sqlite.prepare("SELECT COUNT(*) n FROM daily_usage").get().n,0);
});
