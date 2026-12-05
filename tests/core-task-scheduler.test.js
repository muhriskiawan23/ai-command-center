import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoreContext} from '../src/core/contracts.js';
import {createCoreRegistry} from '../src/core/registry.js';
import {buildTaskPlan} from '../src/core/task-plan.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
const steps=[{id:'research',capability:'research',action:'research.example',dependsOn:[]},{id:'merge',capability:'forge',action:'forge.merge',dependsOn:['research']}];
const desc=(key,effect='read',maxCostMicroUsd=0)=>({key,effect,dataClass:'private',permission:key,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd});
const registry=createCoreRegistry([desc('research.example'),desc('forge.merge','write')]);
const context=createCoreContext({principal:{kind:'user',subjectId:'u1'},channel:'chat',requestId:'r1',workspaceId:'w1',taskId:'t1',deadlineAt:200,maxCostMicroUsd:0,maxSteps:2},100);
const initial=()=>createTaskState('t1',buildTaskPlan(steps));
const ready=(state,patch={})=>inspectTaskReadiness({context,state,registry,now:150,allowedPermissions:['research.example','forge.merge'],...patch});
const event=(state,type,patch)=>applyTaskEvent(state,{type,taskId:'t1',expectedRevision:state.revision,...patch});
const start=state=>event(state,'start',{stepId:'research',runId:'run1',admissionRef:'admit1'});
const finish=(state,outcome='succeeded')=>event(state,'finish',{stepId:'research',runId:'run1',receiptRef:'receipt1',outcome});
test('dependency-ready read remains an admission candidate, not a dispatch permit',()=>{
 const s=initial(),r=ready(s);assert.deepEqual(r.steps,[{stepId:'research',action:'research.example',disposition:'admission_required'}]);
 assert.equal(r.expectedRevision,0);assert.ok(Object.isFrozen(r.steps[0]));assert.equal(r.execute,undefined);assert.equal(s.revision,0);
});
test('running task is serial; successful dependency exposes Forge approval requirement',()=>{
 const s=start(initial());assert.equal(ready(s).status,'wait_for_running');
 let x=finish(s);assert.equal(ready(x).steps[0].disposition,'approval_required');
 x=event(x,'wait_for_approval',{stepId:'merge'});x=event(x,'approval_observed',{stepId:'merge',approvalRef:'ap1'});
 assert.equal(ready(x).steps[0].disposition,'approval_verification_required');
});
test('unknown action, missing permission and cost ceiling fail closed',()=>{
 const s=initial();assert.equal(ready(s,{registry:createCoreRegistry([])}).steps[0].disposition,'unknown_action');
 assert.equal(ready(s,{allowedPermissions:[]}).steps[0].disposition,'permission_required');
 assert.equal(ready(s,{registry:createCoreRegistry([desc('research.example','read',1)])}).steps[0].disposition,'cost_ceiling');
});
test('deadline, cancellation and uncertainty suppress new candidates',()=>{
 const s=initial();assert.equal(ready(s,{now:200}).status,'deadline');
 assert.equal(ready(event(s,'cancel_requested',{})).status,'stopped');
 assert.equal(ready(finish(start(s),'uncertain')).status,'reconciliation_required');
});
test('invalid context, task identity and mismatched capability namespace rejected',()=>{
 const s=initial();assert.throws(()=>ready(s,{context:{...context,taskId:'other'}}),/invalid_scheduler_context/);
 assert.throws(()=>ready(s,{context:{...context,maxSteps:1}}),/invalid_scheduler_context/);
 const bad=createTaskState('t1',buildTaskPlan([{id:'x',capability:'chat',action:'research.example',dependsOn:[]}]));
 assert.equal(ready(bad).status,'reconciliation_required');assert.deepEqual(ready(bad).steps,[]);
});
