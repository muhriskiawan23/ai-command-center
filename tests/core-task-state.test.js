import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTaskPlan} from '../src/core/task-plan.js';
import {createTaskState,applyTaskEvent,describeTaskReadiness} from '../src/core/task-state.js';
const step=(id,dependsOn=[])=>({id,capability:'agent',action:'agent.example',dependsOn});
const initial=()=>createTaskState('t1',buildTaskPlan([step('a'),step('b',['a']),step('c')]));
const event=(s,type,patch={})=>applyTaskEvent(s,{taskId:s.taskId,expectedRevision:s.revision,type,...patch});
const start=(s,stepId)=>event(s,'start',{stepId,runId:'run-'+stepId,admissionRef:'admit-'+stepId});
const finish=(s,stepId,outcome='succeeded')=>event(s,'finish',{stepId,runId:'run-'+stepId,receiptRef:'receipt-'+stepId,outcome});
test('state enforces dependencies, preserves immutable snapshots, and reaches success',()=>{
 const s=initial();assert.throws(()=>start(s,'b'),/step_not_ready/);
 let x=start(s,'a');x=start(x,'c');x=finish(x,'a');x=start(x,'b');x=finish(x,'c');x=finish(x,'b');
 assert.equal(x.status,'succeeded');assert.equal(s.revision,0);assert.equal(s.steps[0].status,'pending');assert.ok(Object.isFrozen(x.steps[0]));
 assert.throws(()=>event(x,'cancel_requested'),/task_terminal/);
});
test('approval waiting is recorded but does not itself authorize execution',()=>{
 let x=event(initial(),'wait_for_approval',{stepId:'a'});
 assert.equal(x.status,'awaiting_approval');assert.throws(()=>start(x,'a'),/invalid_step_transition/);
 x=event(x,'approval_observed',{stepId:'a',approvalRef:'approval-a'});
 assert.equal(x.steps[0].approvalRef,'approval-a');
 assert.throws(()=>event(x,'start',{stepId:'a',runId:'run-a'}),/invalid_step_transition/);
 assert.equal(start(x,'a').status,'running');
});
test('cancel blocks pending work but waits for running receipt',()=>{
 let x=start(initial(),'a');x=event(x,'cancel_requested');
 assert.equal(x.status,'stopping');assert.throws(()=>start(x,'c'),/step_not_ready/);
 x=finish(x,'a','cancelled');assert.equal(x.status,'cancelled');
 assert.equal(x.steps.find(s=>s.id==='b').status,'blocked');
});
test('uncertain outcome blocks new work and is never retried automatically',()=>{
 let x=start(initial(),'a');x=start(x,'c');x=finish(x,'a','uncertain');
 assert.equal(x.status,'reconciliation_required');assert.throws(()=>start(x,'b'),/step_not_ready/);
 x=finish(x,'c');assert.equal(x.status,'reconciliation_required');assert.throws(()=>start(x,'a'),/task_terminal/);
});
test('revision, task identity, run identity and admission references fail closed',()=>{
 const x=start(initial(),'a');
 assert.throws(()=>applyTaskEvent(x,{taskId:'other',expectedRevision:x.revision,type:'cancel_requested'}),/invalid_task_revision/);
 assert.throws(()=>applyTaskEvent(x,{taskId:x.taskId,expectedRevision:0,type:'cancel_requested'}),/invalid_task_revision/);
 assert.throws(()=>event(x,'finish',{stepId:'a',runId:'other',receiptRef:'r',outcome:'succeeded'}),/invalid_step_receipt/);
 assert.throws(()=>event(x,'start',{stepId:'c',runId:'run-a',admissionRef:'admit-c'}),/invalid_step_transition/);
 assert.throws(()=>event({...x},'cancel_requested'),/invalid_task_revision/);
});
test('failed step stops pending work and waits for other running steps',()=>{
 let x=start(initial(),'a');x=start(x,'c');x=finish(x,'a','failed');assert.equal(x.status,'stopping');
 x=finish(x,'c');assert.equal(x.status,'failed');assert.equal(x.steps.find(s=>s.id==='b').status,'blocked');
});

test('readiness identifies dependency layers for a seven capability workflow without authorizing execution',()=>{
 const caps=['chat','research','memory','automations','agent','forge','studio'];
 const deps=[[],['chat'],['chat'],['memory'],['research','automations'],['agent'],['forge']];
 let x=createTaskState('workflow',buildTaskPlan(caps.map((capability,i)=>({id:capability,capability,action:capability+'.example',dependsOn:deps[i]}))));
 let r=describeTaskReadiness(x);
 assert.deepEqual(r.readyStepIds,['chat']);
 assert.equal(r.executionAuthorized,false);
 assert.equal(r.revision,0);
 assert.ok(Object.isFrozen(r.readyStepIds));
 x=start(x,'chat');
 assert.deepEqual(describeTaskReadiness(x).runningStepIds,['chat']);
 x=finish(x,'chat');
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,['memory','research']);
 x=start(x,'research');x=start(x,'memory');x=finish(x,'memory');
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,['automations']);
 x=start(x,'automations');x=finish(x,'research');x=finish(x,'automations');
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,['agent']);
 for(const id of ['agent','forge','studio']){
  assert.deepEqual(describeTaskReadiness(x).readyStepIds,[id]);
  x=finish(start(x,id),id);
 }
 assert.equal(x.status,'succeeded');
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,[]);
});
test('readiness separates waiting approval and in-flight steps',()=>{
 let x=event(initial(),'wait_for_approval',{stepId:'a'});
 let r=describeTaskReadiness(x);
 assert.deepEqual(r.awaitingApprovalStepIds,['a']);
 assert.deepEqual(r.readyStepIds,['c']);
 assert.deepEqual(r.waitingDependencyStepIds,['b']);
 x=event(x,'approval_observed',{stepId:'a',approvalRef:'approval-a'});
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,['a','c']);
 x=start(x,'a');
 assert.deepEqual(describeTaskReadiness(x).runningStepIds,['a']);
 assert.deepEqual(describeTaskReadiness(x).readyStepIds,['c']);
});
test('readiness stops offering new work after cancellation or uncertain result',()=>{
 let x=start(initial(),'a');x=start(x,'c');x=finish(x,'a','uncertain');
 let r=describeTaskReadiness(x);
 assert.equal(r.status,'reconciliation_required');
 assert.deepEqual(r.readyStepIds,[]);
 assert.deepEqual(r.runningStepIds,['c']);
 x=event(start(initial(),'a'),'cancel_requested');
 r=describeTaskReadiness(x);
 assert.equal(r.status,'stopping');
 assert.deepEqual(r.readyStepIds,[]);
 assert.deepEqual(r.runningStepIds,['a']);
 assert.throws(()=>describeTaskReadiness({...x}),/invalid_task_state/);
});

test('dependency readiness never implies concurrent generic journal admission',()=>{
 let x=start(initial(),'a');
 let r=describeTaskReadiness(x);
 assert.deepEqual(r.readyStepIds,['c']);
 assert.equal(r.genericStartBlock,'run_in_progress');
 assert.deepEqual(r.genericStartCandidateStepIds,[]);
 x=finish(x,'a');
 r=describeTaskReadiness(x);
 assert.equal(r.genericStartBlock,null);
 assert.deepEqual(r.genericStartCandidateStepIds,['c','b']);
 assert.equal(r.executionAuthorized,false);
});
test('dedicated Forge and observed approval steps cannot use generic admission hints',()=>{
 let x=createTaskState('mixed',buildTaskPlan([
  {id:'forge',capability:'forge',action:'forge.commit',dependsOn:[]},
  {id:'agent',capability:'agent',action:'agent.example',dependsOn:[]},
  {id:'chat',capability:'chat',action:'chat.example',dependsOn:[]}
 ]));
 x=event(x,'wait_for_approval',{stepId:'agent'});
 x=event(x,'approval_observed',{stepId:'agent',approvalRef:'approval-agent'});
 const r=describeTaskReadiness(x);
 assert.deepEqual(r.readyStepIds,['agent','chat','forge']);
 assert.deepEqual(r.dedicatedAdapterStepIds,['agent','forge']);
 assert.deepEqual(r.genericStartCandidateStepIds,['chat']);
 assert.equal(r.executionAuthorized,false);
});
test('reserved automation and historical mismatched plans expose no generic start candidates',()=>{
 for(const [taskId,capability,action] of [
  ['automation:review','automations','automations.review_due'],
  ['ordinary','automations','automations.review_due'],
  ['historical','chat','forge.commit']
 ]){
  const x=createTaskState(taskId,buildTaskPlan([{id:'step',capability,action,dependsOn:[]}]));
  const r=describeTaskReadiness(x);
  assert.deepEqual(r.readyStepIds,['step']);
  assert.equal(r.genericStartBlock,'dedicated_or_invalid_plan');
  assert.deepEqual(r.genericStartCandidateStepIds,[]);
  assert.equal(r.executionAuthorized,false);
 }
});
