import test from 'node:test';
import assert from 'node:assert/strict';
import {CORE_CHANNELS,createCoreContext,defineCoreCapability} from '../src/core/contracts.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
const canonical='automation:'+'a'.repeat(64);
const step=(id,capability,action,dependsOn=[])=>({id,capability,action,dependsOn,status:'pending',approvalRef:null});
const review=()=>step('review','automations','automations.review_due');
const research=()=>step('research','research','research.example');
function inspect(channel,taskId,steps,{status='pending',revision=0,maxCostMicroUsd=0,now=150}={}){
 const context=createCoreContext({principal:{kind:'user',subjectId:'u1'},channel,requestId:'r1',workspaceId:'w1',taskId,deadlineAt:200,maxCostMicroUsd,maxSteps:64},100);
 let lookups=0;
 const registry={get(key){lookups++;return defineCoreCapability({key,effect:'read',dataClass:'private',permission:key,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:0});}};
 const result=inspectTaskReadiness({context,state:{version:1,taskId,revision,stopping:false,status,steps},registry,now,allowedPermissions:['automations.review_due','research.example']});
 return {result,lookups};
}
for(const channel of CORE_CHANNELS){
 test(channel+': canonical review is manual only',()=>{const {result,lookups}=inspect(channel,canonical,[review()]);assert.equal(result.status,'owner_review_required');assert.deepEqual(result.steps,[]);assert.equal(lookups,0);});
 test(channel+': reserved review on ordinary task is not a candidate',()=>{const {result,lookups}=inspect(channel,'ordinary',[review()]);assert.equal(result.status,'automation_dispatch_disabled');assert.deepEqual(result.steps,[]);assert.equal(lookups,0);});
 test(channel+': mixed plan with disguised review blocks all candidates',()=>{const {result,lookups}=inspect(channel,'ordinary',[research(),step('review','chat','automations.review_due',['research'])]);assert.equal(result.status,'automation_dispatch_disabled');assert.deepEqual(result.steps,[]);assert.equal(lookups,0);});
}
test('ordinary research remains an admission candidate outside automation',()=>{for(const channel of CORE_CHANNELS.filter(c=>c!=='automation')){const {result,lookups}=inspect(channel,'ordinary',[research()]);assert.equal(result.status,'candidates');assert.equal(result.steps[0].disposition,'admission_required');assert.equal(lookups,1);}});
test('malformed automation identity or nonzero budget cannot become manual review',()=>{for(const [taskId,opts] of [['automation:bad',{}],[canonical,{maxCostMicroUsd:1}]]){const {result,lookups}=inspect('chat',taskId,[review()],opts);assert.equal(result.status,'automation_dispatch_disabled');assert.equal(lookups,0);}});
test('stopped and deadline precedence preserved',()=>{assert.equal(inspect('chat',canonical,[review()],{status:'succeeded'}).result.status,'stopped');assert.equal(inspect('chat',canonical,[review()],{now:200}).result.status,'deadline');});
