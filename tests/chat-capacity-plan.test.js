import test from "node:test";
import assert from "node:assert/strict";
import {createProtectedPool} from "../evaluation/chat-capacity-plan.js";

test("1000 synthetic identities have protected first turns across disjoint guest/free pools",()=>{
  const guest=createProtectedPool({target:200,constraints:[{limit:220,perTurn:1}]});
  const free=createProtectedPool({target:800,constraints:[{limit:850000,perTurn:1000},{limit:900,perTurn:1}]});
  assert.ok(guest.meetsTarget&&free.meetsTarget);
  for(const [pool,prefix,n] of [[guest,"guest",200],[free,"account",800]]){
    assert.ok(pool.admit(prefix+"0"));
    for(let i=0;i<2000;i++)pool.admit(prefix+"0");
    assert.equal(pool.snapshot().protectedRemaining,n-1);
    for(let i=1;i<n;i++)assert.ok(pool.admit(prefix+i));
    assert.equal(pool.snapshot().firstServed,n);
    assert.equal(pool.snapshot().remaining,0);
    assert.equal(pool.admit(prefix+"new"),false);
  }
});
test("capacity deficit is visible before launch, including token ceilings",()=>{
  const pool=createProtectedPool({target:1000,constraints:[{limit:1000,perTurn:1},{limit:200000,perTurn:1000}]});
  assert.equal(pool.ceiling,200);
  assert.equal(pool.shortfall,800);
  assert.equal(pool.meetsTarget,false);
  assert.ok(pool.admit("first"));
  assert.equal(pool.admit("first"),false);
  assert.equal(pool.snapshot().protectedRemaining,199);
});
test("finite cost budget is never exceeded even when every account retries",()=>{
  const pool=createProtectedPool({target:1000,constraints:[{limit:200000,perTurn:820}]});
  assert.equal(pool.ceiling,243);
  assert.equal(pool.shortfall,757);
  for(let i=0;i<1000;i++){pool.admit("account"+i);pool.admit("account"+i);}
  assert.equal(pool.snapshot().spent,243);
  assert.ok(pool.snapshot().spent*820<=200000);
});
test("zero capacity and invalid assumptions fail safely",()=>{
  const pool=createProtectedPool({target:1,constraints:[{limit:0,perTurn:1}]});
  assert.equal(pool.admit("one"),false);
  for(const bad of [0,-1,NaN,0.5,Infinity])assert.throws(()=>createProtectedPool({target:1,constraints:[{limit:1,perTurn:bad}]}));
});

test("extra identities can consume remaining capacity after first-turn target",()=>{
 const pool=createProtectedPool({target:1,constraints:[{limit:4,perTurn:1}]});
 for(let i=0;i<4;i++)assert.ok(pool.admit("id"+i));
 assert.deepEqual(pool.snapshot(),{spent:4,firstServed:4,protectedRemaining:0,remaining:0});
 assert.equal(pool.admit("extra"),false);
 const noProtection=createProtectedPool({target:0,constraints:[{limit:2,perTurn:1}]});
 assert.ok(noProtection.admit("first"));
 assert.ok(noProtection.admit("second"));
 assert.equal(noProtection.admit("third"),false);
});
