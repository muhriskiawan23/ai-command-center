import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTaskPlan} from '../src/core/task-plan.js';
const step=(id,capability,dependsOn=[])=>({id,capability,action:capability+'.example',dependsOn});
test('one instruction can describe all seven capabilities in dependency order',()=>{
 const p=buildTaskPlan([step('notify','automations',['build']),step('report','studio',['research','memory']),step('build','forge',['report']),step('memory','memory',['plan']),step('research','research',['plan']),step('reply','chat',['notify']),step('plan','agent')]);
 assert.deepEqual(p.dependencyLayers,[['plan'],['memory','research'],['report'],['build'],['notify'],['reply']]);
 assert.equal(p.steps.length,7);
});
test('task plan rejects missing dependencies, self references and cycles',()=>{
 assert.throws(()=>buildTaskPlan([step('a','chat',['missing'])]),/invalid_plan_dependency/);
 assert.throws(()=>buildTaskPlan([step('a','chat',['a'])]),/invalid_plan_dependency/);
 assert.throws(()=>buildTaskPlan([step('a','chat',['b']),step('b','research',['a'])]),/cyclic_plan/);
});
test('task plan rejects unknown capabilities, duplicate IDs and excess steps',()=>{
 assert.throws(()=>buildTaskPlan([step('a','unknown')]),/invalid_plan_step/);
 assert.throws(()=>buildTaskPlan([step('a','chat'),step('a','research')]),/invalid_plan_step/);
 assert.throws(()=>buildTaskPlan([step('a','chat'),step('b','research')],1),/invalid_plan_size/);
 assert.throws(()=>buildTaskPlan([]),/invalid_plan_size/);
});
test('plan copies only metadata and cannot convey execution permission',()=>{
 const source={...step('a','forge'),approved:true,secret:'synthetic',handler:()=>{}};
 const p=buildTaskPlan([source]);
 source.action='changed';source.dependsOn.push('b');
 assert.equal(p.steps[0].action,'forge.example');assert.deepEqual(p.steps[0].dependsOn,[]);
 assert.equal(p.steps[0].approved,undefined);assert.equal(p.steps[0].secret,undefined);
 assert.ok(Object.isFrozen(p));assert.ok(Object.isFrozen(p.steps[0]));assert.ok(Object.isFrozen(p.dependencyLayers[0]));
});
test('independent dependencies are structural candidates not concurrency permission',()=>{
 const p=buildTaskPlan([step('z','chat'),step('a','forge')]);
 assert.deepEqual(p.dependencyLayers,[['a','z']]);assert.equal(p.execute,undefined);
});

test('maximum dense plan preserves deterministic layers and input independence',()=>{
 const nodes=Array.from({length:64},(_,i)=>'s'+String(i).padStart(2,'0'));
 const graph=nodes.map((name,i)=>step(name,['chat','research','memory','automations','agent','forge','studio'][i%7],nodes.slice(0,i)));
 const expected=nodes.map(x=>[x]);
 assert.deepEqual(buildTaskPlan(graph).dependencyLayers,expected);
 assert.deepEqual(buildTaskPlan([...graph].reverse()).dependencyLayers,expected);
 assert.deepEqual(buildTaskPlan(graph).steps.map(s=>s.id),nodes);
});
test('wide fan-in and fan-out preserve layer boundaries',()=>{
 const roots=Array.from({length:31},(_,i)=>'r'+String(i).padStart(2,'0'));
 const leaves=Array.from({length:32},(_,i)=>'l'+String(i).padStart(2,'0'));
 const graph=[...leaves.map(x=>step(x,'studio',['join'])),step('join','research',roots),...roots.map(x=>step(x,'chat'))];
 assert.deepEqual(buildTaskPlan(graph).dependencyLayers,[roots,['join'],leaves]);
});
test('disconnected cycle cannot return a partial plan',()=>{
 assert.throws(()=>buildTaskPlan([step('free','chat'),step('a','research',['b']),step('b','studio',['a'])]),/cyclic_plan/);
});
test('new planner matches reference layer semantics for deterministic generated DAGs',()=>{
 let seed=7123;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
 for(let k=0;k<100;k++){
  const n=1+Math.floor(random()*64),ids=Array.from({length:n},(_,i)=>'node'+i);
  const graph=ids.map((id,i)=>step(id,'agent',ids.slice(0,i).filter(()=>random()<0.2)));
  const remaining=new Map(graph.map(x=>[x.id,x])),layers=[];
  while(remaining.size){
   const ready=[...remaining.values()].filter(x=>x.dependsOn.every(dep=>!remaining.has(dep))).map(x=>x.id).sort();
   assert.ok(ready.length);layers.push(ready);for(const id of ready)remaining.delete(id);
  }
  assert.deepEqual(buildTaskPlan([...graph].reverse()).dependencyLayers,layers);
 }
});
