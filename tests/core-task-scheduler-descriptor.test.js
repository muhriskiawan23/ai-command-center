import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
const descriptor={version:1,key:'automations.example',permission:'automation.read',effect:'read',dataClass:'private',inputSchemaId:'in',outputSchemaId:'out',requiresApproval:false,maxCostMicroUsd:0};
const context={version:1,channel:'chat',principal:{kind:'user',subjectId:'u1'},workspaceId:'w1',taskId:'t1',deadlineAt:200,maxCostMicroUsd:0,maxSteps:1};
const state={version:1,taskId:'t1',revision:0,stopping:false,status:'pending',steps:[{id:'s1',capability:'automations',action:'automations.example',dependsOn:[],status:'pending',approvalRef:null}]};
const inspect=(patch={})=>inspectTaskReadiness({context,state,registry:{get:()=>({...descriptor,...patch})},now:100,allowedPermissions:['automation.read']}).steps[0].disposition;
test('well-formed read remains a candidate, not an authorization',()=>assert.equal(inspect(),'admission_required'));
for(const patch of [{version:2},{effect:'unknown'},{effect:'write'},{effect:'execute'},{effect:'financial'},{maxCostMicroUsd:undefined},{maxCostMicroUsd:NaN},{maxCostMicroUsd:-1},{maxCostMicroUsd:0.5},{requiresApproval:'false'},{dataClass:'unknown'},{inputSchemaId:null},{outputSchemaId:null}]){
  test('malformed descriptor fails closed: '+Object.keys(patch).join(',')+' '+String(Object.values(patch)[0]),()=>assert.equal(inspect(patch),'invalid_descriptor'));
}
for(const effect of ['write','execute','financial'])test('valid '+effect+' always requires approval',()=>assert.equal(inspect({effect,requiresApproval:true}),'approval_required'));
test('valid nonzero cost still hits cost ceiling',()=>assert.equal(inspect({maxCostMicroUsd:1}),'cost_ceiling'));

test('observed approval on a read remains a verification requirement',()=>{
  const observed={...state,revision:2,steps:[{...state.steps[0],approvalRef:'approval-1'}]};
  const classify=(patch={})=>inspectTaskReadiness({context,state:observed,registry:{get:()=>descriptor},now:100,allowedPermissions:['automation.read'],...patch}).steps[0].disposition;
  assert.equal(classify(),'approval_verification_required');
  assert.equal(classify({allowedPermissions:[]}),'permission_required');
});
test('malformed non-null approval reference never becomes an admission candidate',()=>{
  for(const approvalRef of ['',undefined,123,'bad ref']){
    const observed={...state,steps:[{...state.steps[0],approvalRef}]};
    assert.equal(inspectTaskReadiness({context,state:observed,registry:{get:()=>descriptor},now:100,allowedPermissions:['automation.read']}).steps[0].disposition,'approval_required');
  }
});
