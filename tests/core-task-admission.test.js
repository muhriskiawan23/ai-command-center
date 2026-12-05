import test from 'node:test';
import assert from 'node:assert/strict';
import {assertSerialTaskStart,assertGenericJournalTask} from '../src/core/task-admission.js';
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
const task=(taskId,...actions)=>({taskId,steps:actions.map(action=>({action,capability:action.split('.')[0]}))});
test('generic journal rejects the entire reserved automation namespace',()=>{
  for(const id of ['automation:'+'a'.repeat(64),'automation:bad','automation:'])
    assert.throws(()=>assertGenericJournalTask(task(id,'research.example')), /automation_review_adapter_required/);
});
test('generic journal rejects review actions regardless of task identity',()=>{
  assert.throws(()=>assertGenericJournalTask(task('ordinary','automations.review_due')), /automation_review_adapter_required/);
});
test('mixed plans cannot bypass the review guard by starting another action',()=>{
  for(const actions of [['research.example','automations.review_due'],['automations.review_due','forge.commit']])
    assert.throws(()=>assertGenericJournalTask(task('ordinary',...actions)), /automation_review_adapter_required/);
});
test('other capabilities retain generic journal eligibility, not execution authority',()=>{
  for(const action of ['chat.generate','research.example','memory.read','agent.github_read','forge.commit','studio.example'])
    assert.doesNotThrow(()=>assertGenericJournalTask(task('ordinary',action)));
});

test('generic journal rejects mismatched namespaces for all seven capabilities',()=>{
  for(const capability of ['chat','research','memory','automations','agent','forge','studio'])
    for(const action of ['unqualified','other.example','forgeX.commit'])
      assert.throws(()=>assertGenericJournalTask({taskId:'ordinary',steps:[{capability,action}]}),/task_action_capability_mismatch/);
});
test('disguised Forge actions cannot be generic journal candidates',()=>{
  for(const action of ['forge.pull_request','forge.merge','forge.deploy','forge.commit'])
    assert.throws(()=>assertGenericJournalTask({taskId:'ordinary',steps:[{capability:'chat',action}]}),/task_action_capability_mismatch/);
});
test('reserved review error keeps precedence over namespace mismatch',()=>{
  assert.throws(()=>assertGenericJournalTask({taskId:'ordinary',steps:[{capability:'chat',action:'automations.review_due'}]}),/automation_review_adapter_required/);
});
