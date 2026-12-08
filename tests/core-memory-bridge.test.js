import test from 'node:test';
import assert from 'node:assert/strict';
import {readCoreMemory} from '../src/core/memory-bridge.js';
const principal={kind:'user',subjectId:'user-a'};
const empty={available:false,enabled:false,context:''};
test('guest or absent principal never reads or renders memory',async()=>{
 const fail=()=>{throw Error('unexpected call');};
 for(const p of [null,{kind:'guest',subjectId:'guest-a'}])
  assert.deepEqual(await readCoreMemory({principal:p,readState:fail,renderContext:fail}),empty);
});
test('unavailable or disabled memory never reaches prompt rendering',async()=>{
 const renderContext=()=>{throw Error('unexpected render');};
 for(const state of [{available:false,enabled:true,items:[{content:'sample'}]},{available:true,enabled:false,items:[{content:'sample'}]},{available:true,enabled:'true',items:[]}]){
  const result=await readCoreMemory({principal,readState:async()=>state,renderContext});
  assert.deepEqual(result,{available:state.available,enabled:false,context:''});
 }
});
test('enabled memory uses exact authenticated subject and existing renderer',async()=>{
 const items=[{content:'Prefer short answers'}];let reads=0,renders=0;
 const result=await readCoreMemory({principal,readState:async id=>{reads++;assert.equal(id,'user-a');return {available:true,enabled:true,items};},renderContext:input=>{renders++;assert.equal(input,items);return 'existing-rendered-context';}});
 assert.deepEqual(result,{available:true,enabled:true,context:'existing-rendered-context'});
 assert.equal(reads,1);assert.equal(renders,1);assert.ok(Object.isFrozen(result));assert.equal(result.items,undefined);
});
test('invalid user, state or rendering result fails without returning memory',async()=>{
 const readState=async()=>({available:true,enabled:true,items:null});
 await assert.rejects(readCoreMemory({principal:{kind:'user'},readState,renderContext:()=>''}),/invalid_memory_adapter/);
 await assert.rejects(readCoreMemory({principal,readState,renderContext:()=>''}),/invalid_memory_state/);
 await assert.rejects(readCoreMemory({principal,readState:async()=>({available:true,enabled:true,items:[]}),renderContext:()=>null}),/invalid_memory_context/);
});
test('storage failure propagates to existing chat failure handler; no rendering',async()=>{
 await assert.rejects(readCoreMemory({principal,readState:async()=>{throw Error('synthetic storage failure');},renderContext:()=>{throw Error('unexpected render');}}),/synthetic storage failure/);
});

test('runtime fence suppresses context if session revoked before second read',async()=>{
 let reads=0;
 const result=await readCoreMemory({principal,readState:async()=>{reads++;return {available:true,enabled:true,items:[{content:'private fixture'}]};},reauthorize:async()=>false,renderContext:()=>{throw Error('unexpected render');}});
 assert.deepEqual(result,empty);assert.equal(reads,1);
});
test('runtime fence suppresses disabled or changed memory snapshot',async()=>{
 for(const second of [{available:true,enabled:false,items:[]},{available:true,enabled:true,items:[]},{available:true,enabled:true,items:[{content:'replacement'}]}]){
  let reads=0;
  const r=await readCoreMemory({principal,readState:async()=>++reads===1?{available:true,enabled:true,items:[{content:'private fixture'}]}:second,reauthorize:async()=>true,renderContext:()=>{throw Error('unexpected render');}});
  assert.equal(r.context,'');assert.equal(r.enabled,false);assert.equal(reads,2);
 }
});
test('runtime fence rechecks principal after second snapshot and permits unchanged snapshot',async()=>{
 for(const allow of [false,true]){
  let reads=0,checks=0,renders=0;
  const result=await readCoreMemory({principal,readState:async id=>{assert.equal(id,'user-a');reads++;return {available:true,enabled:true,items:[{content:'fixture'}]};},reauthorize:async id=>{assert.equal(id,'user-a');return ++checks===1||allow;},renderContext:()=>{renders++;return 'verified';}});
  assert.equal(result.context,allow?'verified':'');assert.equal(reads,2);assert.equal(checks,2);assert.equal(renders,allow?1:0);
 }
});
test('runtime fence pins owner despite mutable principal object',async()=>{
 const actor={...principal};let reads=0;
 const result=await readCoreMemory({principal:actor,readState:async id=>{assert.equal(id,'user-a');reads++;return {available:true,enabled:true,items:[]};},reauthorize:async()=>{actor.subjectId='other';return true;},renderContext:()=>{throw Error('unexpected render');}});
 assert.deepEqual(result,empty);assert.equal(reads,1);
});


test('final runtime fence rejects a changed opt-in or unavailable snapshot after reauthorization',async()=>{
 for(const patch of [{enabled:false},{available:false},{items:null}]){
  let checks=0,reads=0,renders=0;
  const current={available:true,enabled:true,items:[{content:'private synthetic memory'}]};
  const result=await readCoreMemory({principal,readState:async()=>{reads++;return current;},reauthorize:async()=>{if(++checks===2)Object.assign(current,patch);return true;},renderContext:()=>{renders++;return 'unexpected';}});
  assert.equal(result.context,'');assert.equal(result.enabled,false);assert.equal(reads,2);assert.equal(checks,2);assert.equal(renders,0);
 }
});
test('runtime fence stops before second storage read when principal kind changes',async()=>{
 const actor={...principal};let reads=0;
 const result=await readCoreMemory({principal:actor,readState:async()=>{reads++;return {available:true,enabled:true,items:[]};},reauthorize:async()=>{actor.kind='guest';return true;},renderContext:()=>{throw Error('unexpected render');}});
 assert.deepEqual(result,empty);assert.equal(reads,1);
});
