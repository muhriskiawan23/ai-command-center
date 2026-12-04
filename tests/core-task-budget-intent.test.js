import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createTaskBudgetIntentInspector} from '../evaluation/core-task-budget-intent.js';
import {createConfiguredTaskModelInspector} from '../src/core/task-model-config.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'};
const target={workspaceId:'w1',taskId:'t1',stepId:'s1',requestId:'r1',expectedRevision:0};
function fixture(t,{action='research.synthesize',effect='read'}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 const journal=createTaskJournal(db);journal.create(scope,{steps:[{id:'s1',capability:action.split('.')[0],action,dependsOn:[]}]});
 const registry=createCoreRegistry([{key:action,permission:action,effect,dataClass:'private',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 const profile=action.startsWith('forge.')?'coding':'research_synthesis';
 const inspector=createConfiguredTaskModelInspector({forgeModelId:'fixture-sol',policies:[{action,profile,minQuality:80,allowAlternative:false}]});
 let now=Date.UTC(2026,11,4,23,59),cost=10,model='fixture-luna',remaining=20,allowed=true,reads=0,mutate=false;
 const start=()=>journal.append(scope,'start',{taskId:'t1',expectedRevision:0,type:'start',stepId:'s1',runId:'run',admissionRef:'admit'});
 const service=()=>createTaskBudgetIntentInspector({journal,inspector,registry,clock:()=>now,readPolicyInputs(s,workload){reads++;assert.deepEqual(s,scope);assert.equal(workload.action,action);if(mutate)start();return {channel:'api',deadlineAt:now+1000,maxCostMicroUsd:20,maxSteps:1,allowedPermissions:allowed?[action]:[],remainingMicroUsd:remaining,candidates:[{id:profile==='coding'?'fixture-sol':model,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:profile,quality:90,evidenceExpiresAt:now+1000,allInCostMicroUsd:cost,estimatedLatencyMs:10}]};}});
 return {db,journal,service,read:(x=target,s=session)=>service().inspect(s,x),start,setCost:v=>cost=v,setModel:v=>model=v,setRemaining:v=>remaining=v,setAllowed:v=>allowed=v,advance:()=>now+=120000,setMutate:()=>mutate=true,reads:()=>reads};
}
test('operation identity is deterministic across request retries and planner reconstruction',t=>{
 const f=fixture(t),a=f.read(),b=f.read({...target,requestId:'r2',provider:'untrusted',estimatedCostMicroUsd:0,day:'wrong'});
 assert.equal(a.status,'reservation_required');assert.equal(a.authorization,'not_granted');assert.deepEqual(a,b);assert.match(a.operationKey,/^task-budget:[a-f0-9]{64}$/);assert.equal(a.modelId,'fixture-luna');assert.equal(a.estimatedCostMicroUsd,10);assert.ok(Object.isFrozen(a.scope));assert.equal(f.journal.read(scope).revision,0);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
});
test('UTC rollover, model and cost changes preserve operation identity but change binding',t=>{
 const f=fixture(t),a=f.read();f.advance();const b=f.read();assert.notEqual(b.day,a.day);assert.equal(b.operationKey,a.operationKey);assert.notEqual(b.bindingDigest,a.bindingDigest);
 f.setModel('fixture-other');const c=f.read();assert.equal(c.operationKey,a.operationKey);assert.notEqual(c.bindingDigest,b.bindingDigest);
 f.setCost(11);const d=f.read();assert.equal(d.operationKey,a.operationKey);assert.notEqual(d.bindingDigest,c.bindingDigest);
});
test('wrong owner, guest, stale revision and invalid target cannot reach policy',t=>{
 const f=fixture(t);assert.throws(()=>f.read(target,null),/authentication_required/);assert.throws(()=>f.read(target,{id:'u2'}),/journal_not_found/);assert.throws(()=>f.read({...target,workspaceId:'w2'}),/journal_not_found/);assert.throws(()=>f.read({...target,expectedRevision:1}),/stale_revision/);assert.throws(()=>f.read({...target,expectedRevision:-1}),/invalid_budget_target/);assert.equal(f.reads(),0);
});
test('permission, insufficient budget, zero quote and approval-required tasks produce no intent',t=>{
 const f=fixture(t);f.setAllowed(false);assert.equal(f.read().reason,'permission_required');f.setAllowed(true);f.setRemaining(9);assert.equal(f.read().reason,'model_unavailable');f.setRemaining(20);f.setCost(0);assert.equal(f.read().reason,'positive_cost_estimate_required');
 const forge=fixture(t,{action:'forge.plan',effect:'execute'});assert.equal(forge.read().reason,'approval_required');assert.equal(forge.journal.read(scope).revision,0);
});
test('running and uncertain task cannot create a replacement reservation',t=>{
 const f=fixture(t);f.start();assert.throws(()=>f.read(),/stale_revision/);assert.equal(f.read({...target,expectedRevision:1}).reason,'wait_for_running');
 f.journal.append(scope,'finish',{taskId:'t1',expectedRevision:1,type:'finish',stepId:'s1',runId:'run',receiptRef:'receipt',outcome:'uncertain'});assert.equal(f.read({...target,expectedRevision:2}).reason,'reconciliation_required');
});
test('journal changes during policy lookup invalidate the intent',t=>{
 const f=fixture(t);f.setMutate();assert.throws(()=>f.read(),/stale_revision/);assert.equal(f.journal.read(scope).revision,1);
});
