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
