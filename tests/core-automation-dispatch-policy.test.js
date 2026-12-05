import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
const taskId='automation:'+'a'.repeat(64);
const review={id:'review',capability:'automations',action:'automations.review_due',dependsOn:[],status:'pending',approvalRef:null};
const context={version:1,principal:{kind:'user',subjectId:'owner'},channel:'automation',workspaceId:'workspace',taskId,deadlineAt:200,maxCostMicroUsd:0,maxSteps:4};
const state={version:1,taskId,revision:0,stopping:false,status:'pending',steps:[review]};
function inspect(c={},s={}){
 let reads=0;
 const r=inspectTaskReadiness({context:{...context,...c},state:{...state,...s},registry:{get(action){reads++;return {version:1,key:action,permission:'connector.read',inputSchemaId:'in',outputSchemaId:'out',effect:'read',dataClass:'private',requiresApproval:false,maxCostMicroUsd:0};}},now:100,allowedPermissions:['connector.read']});
 assert.equal(reads,0);assert.deepEqual(r.steps,[]);return r.status;
}
test('scheduled review is manual even when registry and permissions would allow admission',()=>assert.equal(inspect(),'owner_review_required'));
test('automation task remains manual if reopened through chat or API',()=>{for(const channel of ['chat','api','forge'])assert.equal(inspect({channel}),'owner_review_required');});
test('automation-origin connector, Forge, research and paid model actions are not execution candidates',()=>{for(const [capability,action] of [['agent','agent.github_read'],['forge','forge.merge'],['research','research.search'],['chat','chat.generate']])assert.equal(inspect({taskId:'other-task'},{taskId:'other-task',steps:[{...review,capability,action}]}),'automation_dispatch_disabled');});
test('changed review plan, budget or revision cannot inherit manual review authority',()=>{assert.equal(inspect({maxCostMicroUsd:1}),'automation_dispatch_disabled');assert.equal(inspect({},{revision:1}),'automation_dispatch_disabled');assert.equal(inspect({},{steps:[review,{...review,id:'extra'}]}),'automation_dispatch_disabled');assert.equal(inspect({},{steps:[{...review,approvalRef:'approval'}]}),'automation_dispatch_disabled');});
test('terminal or uncertain review keeps existing stop and reconciliation gates',()=>{assert.equal(inspect({},{status:'cancelled'}),'stopped');assert.equal(inspect({},{status:'reconciliation_required'}),'reconciliation_required');});
