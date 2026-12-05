import test from 'node:test';
import assert from 'node:assert/strict';
import {CORE_CHANNELS,createCoreContext,defineCoreCapability} from '../src/core/contracts.js';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
import {assertGenericJournalTask} from '../src/core/task-admission.js';
const normal={id:'a',capability:'research',action:'research.example',dependsOn:[]};
const bad={id:'b',capability:'chat',action:'forge.merge',dependsOn:['a']};
const initial=(steps=[normal,bad],taskId='t1')=>createTaskState(taskId,{steps});
const advance=(s,type,extra)=>applyTaskEvent(s,{taskId:s.taskId,expectedRevision:s.revision,type,...extra});
const start=s=>advance(s,'start',{stepId:'a',runId:'run',admissionRef:'admit'});
const finish=s=>advance(s,'finish',{stepId:'a',runId:'run',receiptRef:'receipt',outcome:'succeeded'});
function inspect(state,{channel='chat',now=150}={}){
 let reads=0;
 const context=createCoreContext({principal:{kind:'user',subjectId:'u1'},requestId:'r1',workspaceId:'w1',taskId:state.taskId,channel,deadlineAt:200,maxCostMicroUsd:0,maxSteps:64},100);
 const result=inspectTaskReadiness({context,state,now,allowedPermissions:['research.example','forge.merge'],registry:{get(key){reads++;return defineCoreCapability({key,permission:key,effect:'read',dataClass:'private',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:0});}}});
 return {result,reads};
}
function quarantine(s,opts){assert.throws(()=>assertGenericJournalTask(s),/task_action_capability_mismatch/);const {result,reads}=inspect(s,opts);assert.equal(result.status,'reconciliation_required');assert.deepEqual(result.steps,[]);assert.equal(result.expectedRevision,s.revision);assert.equal(reads,0);}
for(const channel of CORE_CHANNELS.filter(c=>c!=='automation'))test('mixed pending plan quarantined on '+channel,()=>quarantine(initial(),{channel}));
test('running mixed plan requires reconciliation instead of waiting indefinitely',()=>quarantine(start(initial())));
test('completed dependency does not expose disguised action',()=>quarantine(finish(start(initial()))));
test('single mismatched action quarantined',()=>quarantine(initial([{...bad,dependsOn:[]}])));
test('ordinary read remains candidate',()=>{const {result,reads}=inspect(initial([normal]));assert.equal(result.steps[0].disposition,'admission_required');assert.equal(reads,1);});
test('ordinary running task still waits',()=>assert.equal(inspect(start(initial([normal]))).result.status,'wait_for_running'));
test('deadline and stopped precedence remain',()=>{assert.equal(inspect(initial(),{now:200}).result.status,'deadline');assert.equal(inspect(advance(initial(),'cancel_requested',{})).result.status,'stopped');});
test('reserved review and automation channel keep existing behavior',()=>{const review={id:'review',capability:'automations',action:'automations.review_due',dependsOn:[]};assert.equal(inspect(initial([review],'automation:'+'a'.repeat(64))).result.status,'owner_review_required');assert.equal(inspect(initial([normal,{...bad,action:'automations.review_due'}])).result.status,'automation_dispatch_disabled');assert.equal(inspect(initial(),{channel:'automation'}).result.status,'automation_dispatch_disabled');});
