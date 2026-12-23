import test from "node:test";
import assert from "node:assert/strict";
import { assertRoutineBindingParity } from "../scripts/routine-release-binding-parity.mjs";
const version=(bindings)=>({resources:{bindings}});
const original=[
 {name:"AI",type:"ai"},
 {name:"ASSETS",type:"assets"},
 {name:"DB",type:"d1",id:"test-database"},
 {name:"KEY",type:"secret_text"},
 {name:"LIMIT",type:"plain_text",text:"7"},
 {name:"VOICE",type:"plain_text",text:"false"}
];
test("routine release requires exact binding metadata; order is immaterial",()=>{
 assert.deepEqual(assertRoutineBindingParity(version(original),version([...original].reverse())),{bindingCount:6});
});
test("routine release rejects missing configuration, extras, type and value drift",()=>{
 for(const b of [
   original.filter(x=>x.name!=="LIMIT"),
   [...original,{name:"OTHER",type:"plain_text",text:"value"}],
   original.map(x=>x.name==="LIMIT"?{...x,type:"secret_text"}:x),
   original.map(x=>x.name==="LIMIT"?{...x,text:"8"}:x),
   original.map(x=>x.name==="VOICE"?{...x,text:"true"}:x),
   original.map(x=>x.name==="DB"?{...x,id:"other-database"}:x)
 ])assert.throws(()=>assertRoutineBindingParity(version(original),version(b)),/binding parity failed/);
});
test("invalid metadata fails closed and does not print binding values",()=>{
 assert.throws(()=>assertRoutineBindingParity(version(original),version([])),/metadata unavailable/);
 assert.throws(()=>assertRoutineBindingParity(version(original),version([...original,original[0]])),/duplicate/);
 assert.throws(()=>assertRoutineBindingParity(version(original),version(original.map(x=>x.name==="LIMIT"?{name:x.name,type:x.type}:x))),/metadata unavailable/);
 assert.throws(()=>assertRoutineBindingParity(version(original),version(original.map(x=>x.name==="LIMIT"?{...x,text:"test-private-value"}:x))),err=>!err.message.includes("test-private-value")&&/parity failed/.test(err.message));
});
test("secret metadata comparison uses only names and types, not values",()=>{
 const active=original.map(x=>x.name==="KEY"?{...x,text:"fixture-only"}:x);
 assert.deepEqual(assertRoutineBindingParity(version(active),version(original)),{bindingCount:6});
});


test("routine release permits only the additive production usage fail-closed guard",()=>{
 const guarded=[...original,{name:"BOR_REQUIRE_USAGE_BINDINGS",type:"plain_text",text:"true"}];
 assert.deepEqual(assertRoutineBindingParity(version(original),version(guarded)),{bindingCount:6});
 assert.throws(()=>assertRoutineBindingParity(version(original),version([...original,{name:"BOR_REQUIRE_USAGE_BINDINGS",type:"plain_text",text:"false"}])),/binding parity failed/);
 assert.throws(()=>assertRoutineBindingParity(version(original),version([...guarded,{name:"OTHER",type:"plain_text",text:"value"}])),/binding parity failed/);
});
