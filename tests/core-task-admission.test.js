import test from 'node:test';
import assert from 'node:assert/strict';
import {assertSerialTaskStart} from '../src/core/task-admission.js';
const state=(...statuses)=>({steps:statuses.map(status=>({status}))});
test('new start cannot overlap an existing run',()=>{
  assert.throws(()=>assertSerialTaskStart(state('running','pending'),{type:'start'}),/task_run_in_progress/);
});
test('new start can proceed when no run remains, subject to other journal checks',()=>{
  for(const statuses of [['pending'],['succeeded','pending'],['awaiting_approval','pending']])
    assert.doesNotThrow(()=>assertSerialTaskStart(state(...statuses),{type:'start'}));
});
test('finish and cancellation remain available while a run is active',()=>{
  for(const type of ['finish','cancel_requested','wait_for_approval','approval_observed'])
    assert.doesNotThrow(()=>assertSerialTaskStart(state('running','pending'),{type}));
});
