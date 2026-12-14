import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskBudgetIntentInspector} from '../evaluation/core-task-budget-intent.js';
const target={workspaceId:'w1',taskId:'t1',stepId:'s1',requestId:'r1',expectedRevision:0};
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
function fixture({second={},third={},planPatch={},policyHook}={}){
 const step={id:'s1',capability:'research',action:'research.synthesize',dependsOn:[],status:'pending',approvalRef:null,runId:null,admissionRef:null,receiptRef:null};
 const initial={version:1,taskId:'t1',revision:0,status:'pending',stopping:false,steps:[step]};
 let reads=0,policyReads=0,modelReads=0;
 const service=createTaskBudgetIntentInspector({journal:{read(s){assert.deepEqual(s,scope);reads++;return structuredClone({...initial,...(reads===2?second:reads===3?third:{})});}},registry:{get(){}},clock:()=>100,
 readPolicyInputs(){policyReads++;policyHook?.();return {channel:'api',deadlineAt:200,maxCostMicroUsd:20,maxSteps:2,allowedPermissions:[],candidates:[],remainingMicroUsd:20};},
 inspector:{inspect({state,stepId}){modelReads++;return {taskId:state.taskId,stepId,expectedRevision:state.revision,status:'admission_required',selection:{status:'candidate',requiresReservation:true,provider:'openai',modelId:'fixture-luna',estimatedCostMicroUsd:10},...planPatch};}}});
 return {inspect:()=>service.inspect({id:'u1'},target),reads:()=>reads,policyReads:()=>policyReads,modelReads:()=>modelReads,step};
}
test('stable snapshot preserves intent and does not grant authorization',()=>{const f=fixture();const r=f.inspect();assert.equal(r.status,'reservation_required');assert.equal(r.authorization,'not_granted');assert.equal(r.action,'research.synthesize');assert.equal(f.reads(),3);});
test('same revision workload change before policy lookup rejects without reading policy',()=>{const f=fixture({second:{steps:[{...fixture().step,action:'research.other'}]}});assert.throws(f.inspect,/reservation_snapshot_changed/);assert.equal(f.policyReads(),0);assert.equal(f.modelReads(),0);});
test('same revision workload change after planning rejects intent',()=>{const f=fixture({third:{steps:[{...fixture().step,action:'research.other'}]}});assert.throws(f.inspect,/reservation_snapshot_changed/);assert.equal(f.modelReads(),1);});
test('same revision approval change rejects intent',()=>{const f=fixture({third:{steps:[{...fixture().step,approvalRef:'ap1'}]}});assert.throws(f.inspect,/reservation_snapshot_changed/);});
test('same revision other step change rejects entire snapshot',()=>{const f=fixture({third:{steps:[fixture().step,{...fixture().step,id:'s2',dependsOn:['s1']}]}});assert.throws(f.inspect,/reservation_snapshot_changed/);});
test('revision change before policy retains stale revision error',()=>{const f=fixture({second:{revision:1}});assert.throws(f.inspect,/stale_revision/);assert.equal(f.policyReads(),0);});
test('revision change after planning retains stale revision error',()=>{assert.throws(fixture({third:{revision:1}}).inspect,/stale_revision/);});
for(const planPatch of [{taskId:'other'},{stepId:'other'}])test('mismatched planner identity '+Object.keys(planPatch)[0]+' cannot create intent',()=>{assert.throws(fixture({planPatch}).inspect,/invalid_budget_plan_binding/);});
