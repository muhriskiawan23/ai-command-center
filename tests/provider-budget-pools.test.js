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


test("protected first-call headroom prevents repeat usage from excluding new accounts",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const env={...base,DB,USAGE_SALT:"synthetic-test-only",BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:"true",
   BOR_WORKERS_TEXT_POOL_USER_FIRST_COUNT:"4",BOR_WORKERS_TEXT_POOL_USER_FIRST_USD:"0.01",BOR_WORKERS_TEXT_POOL_USER_ACCOUNT_USD:"0.025"};
 const counter="test:protected";
 const take=(id,n=10000)=>reserveProviderBudget(env,day,"workers",counter,n,100000,"user","user:"+id);
 assert.equal(await take("alice"),10000);
 assert.equal(await take("alice"),20000);
 assert.equal(await take("alice",1),null); // remaining 30000 is protected
 assert.equal(await take("bob",10001),null); // first-call ceiling
 for(const id of ["bob","carol","dave"])assert.notEqual(await take(id),null);
 assert.equal(await take("eve"),null);
 const rows=DB.sqlite.prepare("SELECT subject,units FROM daily_usage WHERE subject LIKE ?").all(counter+":pool:user:account:%");
 assert.equal(rows.length,4);
 assert.equal(rows.reduce((s,r)=>s+r.units,0),50000);
 assert.ok(rows.every(r=>/account:[a-f0-9]{64}$/.test(r.subject)));
});
test("account cost ceiling and rejected account reservations leave provider counters unchanged",async t=>{
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const env={...base,DB,USAGE_SALT:"synthetic-test-only",BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:"true",
 BOR_LUNA_TEXT_POOL_GUEST_FIRST_COUNT:"2",BOR_LUNA_TEXT_POOL_GUEST_FIRST_USD:"0.005",BOR_LUNA_TEXT_POOL_GUEST_ACCOUNT_USD:"0.006"};
 const counter="test:account";
 const take=(id,n)=>reserveProviderBudget(env,day,"luna",counter,n,100000,"guest","guest:"+id);
 assert.equal(await take("one",5000),5000);
 assert.equal(await take("one",1000),6000);
 const snapshot=()=>DB.sqlite.prepare("SELECT subject,units FROM daily_usage ORDER BY subject").all();
 const before=snapshot();
 assert.equal(await take("one",1),null);
 assert.deepEqual(snapshot(),before);
 assert.notEqual(await take("two",5000),null);
 await assert.rejects(reserveProviderBudget(env,day,"luna",counter,1,100000,"guest"),/provider_account_pool_unavailable/);
});
