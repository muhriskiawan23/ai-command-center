import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
import {CORE_CHANNELS,createCoreContext,defineCoreCapability} from '../src/core/contracts.js';
const descriptor=defineCoreCapability({key:'agent.plan',permission:'agent.plan',effect:'read',dataClass:'private',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:0});
const input={principal:{kind:'user',subjectId:'owner'},requestId:'request',workspaceId:'workspace',taskId:'task',deadlineAt:200,maxCostMicroUsd:0,maxSteps:2,channel:'chat'};
const context=createCoreContext(input,100);
const state={version:1,taskId:'task',revision:0,status:'pending',stopping:false,steps:[{id:'plan',capability:'agent',action:descriptor.key,dependsOn:[],status:'pending',approvalRef:null}]};
function fixture(){let reads=0;return {inspect:(c=context,s=state)=>inspectTaskReadiness({context:c,state:s,now:150,allowedPermissions:[descriptor.permission],registry:{get(){reads++;return descriptor;}}}),reads:()=>reads};}
for(const channel of [undefined,null,'','unknown','Automation',{},['chat']])test('reject invalid channel '+JSON.stringify(channel),()=>{const f=fixture();assert.throws(()=>f.inspect({...context,channel}),/invalid_scheduler_context/);assert.equal(f.reads(),0);});
for(const channel of CORE_CHANNELS)test('valid contract channel '+channel,()=>{const f=fixture(),r=f.inspect(createCoreContext({...input,channel},100));if(channel==='automation'){assert.equal(r.status,'automation_dispatch_disabled');assert.equal(f.reads(),0);}else{assert.equal(r.steps[0].disposition,'admission_required');assert.equal(f.reads(),1);}});
test('scheduled review remains manual across all valid channels',()=>{const f=fixture(),taskId='automation:'+'a'.repeat(64);for(const channel of CORE_CHANNELS){const r=f.inspect(createCoreContext({...input,taskId,channel},100),{...state,taskId,steps:[{id:'review',capability:'automations',action:'automations.review_due',dependsOn:[],status:'pending',approvalRef:null}]});assert.equal(r.status,'owner_review_required');}assert.equal(f.reads(),0);});
