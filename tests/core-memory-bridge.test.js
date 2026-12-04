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
