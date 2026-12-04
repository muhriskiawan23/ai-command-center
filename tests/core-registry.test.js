import test from "node:test";
import assert from "node:assert/strict";
import { createCoreRegistry } from "../src/core/registry.js";

const descriptor = (key, effect = "read") => ({
 key,effect,dataClass:"private",permission:"test.read",
 inputSchemaId:"test-input-v1",outputSchemaId:"test-output-v1",
 maxCostMicroUsd:0
});
test("registry copies validated immutable descriptors in stable order",()=>{
 const source=[descriptor("research.search"),descriptor("chat.reply")];
 const registry=createCoreRegistry(source);
 source[0].key="changed";source.push(descriptor("new.tool"));
 assert.deepEqual(registry.list().map(x=>x.key),["chat.reply","research.search"]);
 assert.equal(registry.get("research.search").key,"research.search");
 assert.ok(Object.isFrozen(registry));assert.ok(Object.isFrozen(registry.list()));
 assert.ok(Object.isFrozen(registry.get("research.search")));
});
test("duplicate or malformed registry descriptors fail closed",()=>{
 assert.throws(()=>createCoreRegistry([descriptor("a"),descriptor("a")]),/duplicate_capability_key/);
 assert.throws(()=>createCoreRegistry([descriptor("bad/key")]),TypeError);
 assert.throws(()=>createCoreRegistry([descriptor("a","unknown")]),TypeError);
 assert.throws(()=>createCoreRegistry(null),TypeError);
 assert.throws(()=>createCoreRegistry(Array.from({length:257},(_,i)=>descriptor("tool"+i))),TypeError);
});
test("lookup does not expose unknown or inherited keys",()=>{
 const registry=createCoreRegistry([descriptor("chat.reply")]);
 for(const key of ["missing","__proto__","constructor",null,42,{}])
  assert.equal(registry.get(key),null);
 assert.deepEqual(createCoreRegistry().list(),[]);
});
test("registry metadata cannot confer authorization or disable required approval",()=>{
 const registry=createCoreRegistry([{...descriptor("forge.merge","write"),requiresApproval:false,enabled:true,authorized:true,handler:()=>{throw Error("never");}}]);
 const entry=registry.get("forge.merge");
 assert.equal(entry.requiresApproval,true);
 assert.equal(entry.enabled,undefined);assert.equal(entry.authorized,undefined);
 assert.equal(entry.handler,undefined);assert.equal(registry.execute,undefined);
});
