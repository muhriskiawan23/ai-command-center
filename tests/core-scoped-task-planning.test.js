import test from 'node:test';
import assert from 'node:assert/strict';
import {createScopedTaskPlanning} from '../evaluation/core-scoped-task-planning.js';
import {createConfiguredTaskModelInspector} from '../src/core/task-model-config.js';
const target={workspaceId:'w1',taskId:'t1',stepId:'s1',requestId:'r1'};
const session={id:'u1'};
const state={version:1,taskId:'t1',revision:3,status:'pending',stopping:false,steps:[{id:'s1',capability:'forge',action:'forge.plan',dependsOn:[],status:'pending',approvalRef:null}]};
const descriptor={version:1,key:'forge.plan',permission:'forge.plan',inputSchemaId:'in',outputSchemaId:'out',dataClass:'private',effect:'execute',requiresApproval:true,maxCostMicroUsd:20};
const model=(id,cost)=>({id,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:'coding',quality:90,evidenceExpiresAt:180,allInCostMicroUsd:cost,estimatedLatencyMs:20});
function fixture(patch={}){
 const calls=[];
 const input={channel:'chat',deadlineAt:200,maxCostMicroUsd:40,maxSteps:1,allowedPermissions:['forge.plan'],candidates:[model('fixture-sol',10),model('fixture-luna',1)],remainingMicroUsd:30};
 const inspector=createConfiguredTaskModelInspector({forgeModelId:'fixture-sol',policies:[{action:'forge.plan',profile:'coding',minQuality:80,allowAlternative:false}]});
 const journal={read(scope){calls.push(['journal',scope]);if(scope.userId!=='u1'||scope.workspaceId!=='w1'||scope.taskId!=='t1')throw Error('journal_not_found');return state;}};
 const service=createScopedTaskPlanning({journal,inspector,registry:{get:()=>descriptor},clock:()=>100,readPolicyInputs(scope,workload){calls.push(['policy',scope,workload]);return {...input,...patch};}});
 return {service,calls};
}
test('trusted session and journal bind advisory plan to owner workspace task and revision',()=>{const {service,calls}=fixture();const r=service.inspect(session,target);assert.deepEqual(r.scope,{userId:'u1',workspaceId:'w1',taskId:'t1'});assert.equal(r.requestId,'r1');assert.equal(r.plan.expectedRevision,3);assert.equal(r.plan.selection.modelId,'fixture-sol');assert.equal(r.plan.status,'approval_required');assert.ok(Object.isFrozen(r.scope));assert.deepEqual(calls.map(x=>x[0]),['journal','policy']);assert.equal(calls[0][1],calls[1][1]);});
test('request identity, state, permissions, budget and policy overrides ignored',()=>{const {service}=fixture();const r=service.inspect(session,{...target,userId:'u2',principal:{subjectId:'u2'},state:{revision:99},allowedPermissions:[],remainingMicroUsd:0,policy:{requiredModel:{provider:'openai',id:'fixture-luna'}}});assert.equal(r.scope.userId,'u1');assert.equal(r.plan.expectedRevision,3);assert.equal(r.plan.selection.modelId,'fixture-sol');});
test('cross-owner, cross-workspace and unknown task stop before reading model policy',()=>{for(const [s,t] of [[{id:'u2'},target],[session,{...target,workspaceId:'w2'}],[session,{...target,taskId:'t2'}]]){const {service,calls}=fixture();assert.throws(()=>service.inspect(s,t),/journal_not_found/);assert.deepEqual(calls.map(x=>x[0]),['journal']);}});
test('missing or malformed session and target do not touch adapters',()=>{const {service,calls}=fixture();assert.throws(()=>service.inspect(null,target),/authentication_required/);assert.throws(()=>service.inspect(session,{...target,stepId:'bad id'}),/invalid_planning_target/);assert.deepEqual(calls,[]);});
test('server permission and budget restrictions still apply',()=>{assert.equal(fixture({allowedPermissions:[]}).service.inspect(session,target).plan.status,'permission_required');assert.equal(fixture({remainingMicroUsd:1}).service.inspect(session,target).plan.selection.status,'unavailable');});
test('deadline from server, not target, remains bounded',()=>{assert.throws(()=>fixture({deadlineAt:100}).service.inspect(session,{...target,deadlineAt:200}),/invalid_deadline/);});
test('missing step is never selected',()=>{const {service,calls}=fixture();const r=service.inspect(session,{...target,stepId:'other'});assert.equal(r.plan.status,'step_not_ready');assert.equal(r.plan.selection,null);assert.deepEqual(calls.map(x=>x[0]),['journal']);});
test('policy adapter receives only persisted step identity and revision, not request overrides',()=>{const {service,calls}=fixture();service.inspect(session,{...target,action:'research.synthesize',capability:'research',expectedRevision:999});const workload=calls[1][2];assert.deepEqual(workload,{stepId:'s1',action:'forge.plan',capability:'forge',expectedRevision:3});assert.ok(Object.isFrozen(workload));});
