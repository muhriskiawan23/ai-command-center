// Offline acceptance matrix. All model IDs, costs, scores and latency are fixtures.
// Never calls a provider or authorizes dispatch; not a live quality benchmark.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCoreRegistry} from '../src/core/registry.js';
import {createTaskState} from '../src/core/task-state.js';
import {createCoreContext} from '../src/core/contracts.js';
import {createConfiguredTaskModelInspector} from '../src/core/task-model-config.js';
import {getTaskProfile} from '../src/core/task-profiles.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createScopedTaskPlanning} from '../evaluation/core-scoped-task-planning.js';
import {resolveArtifactHandoff} from '../evaluation/core-artifact-handoff.js';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';
const now=1000, deadlineAt=2000;
const row=(id,profile,extra={})=>({id,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:[...getTaskProfile(profile).requiredCapabilities],qualityCapability:profile,quality:90,evidenceExpiresAt:1800,allInCostMicroUsd:10,estimatedLatencyMs:100,...extra});
const descriptor=(action,effect='read')=>({key:action,effect,dataClass:'private',permission:action,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:100});
const context=taskId=>createCoreContext({principal:{kind:'user',subjectId:'u1'},channel:'chat',workspaceId:'w1',taskId,requestId:'r1',deadlineAt,maxCostMicroUsd:100,maxSteps:2},now);
const profiles=['fast_chat','deep_reasoning','research_synthesis','coding','translation','multimodal_vision','audio','structured_extraction'];
for(const profile of profiles)test('UMI synthetic routing acceptance: '+profile,()=>{
 const action=profile==='coding'?'forge.plan':'chat.'+profile,capability=action.split('.')[0];
 const state=createTaskState('task',{steps:[{id:'s',capability,action,dependsOn:[]}]});
 const registry=createCoreRegistry([descriptor(action,capability==='forge'?'execute':'read')]);
 const pinned=profile==='coding'?'fixture-sol':profile==='fast_chat'?'fixture-luna':null;
 const inspector=createConfiguredTaskModelInspector({forgeModelId:'fixture-sol',policies:[{action,profile,minQuality:80,allowAlternative:false,...(profile==='fast_chat'?{requiredModel:{provider:'openai',id:pinned}}:{})}]});
 const model=row(pinned??'fixture-best',profile),costly=row('fixture-costly',profile,{allInCostMicroUsd:30}),cheapBad=row('fixture-low-quality',profile,{quality:79,allInCostMicroUsd:1});
 const inspect=(candidates,remainingMicroUsd=100)=>inspector.inspect({context:context('task'),state,registry,now,allowedPermissions:[action],stepId:'s',candidates,remainingMicroUsd});
 const r=inspect([costly,cheapBad,model]);assert.equal(r.selection.modelId,model.id);assert.equal(r.selection.requiresReservation,true);assert.equal(r.status,capability==='forge'?'approval_required':'admission_required');
 assert.equal(inspect([model],9).selection.status,'unavailable');
 for(const patch of [{entitlementVerified:false},{policyAllowed:false},{verifiedCapabilities:[]},{evidenceExpiresAt:1100},{allInCostMicroUsd:null},{estimatedLatencyMs:1000}])assert.equal(inspect([{...model,...patch}]).selection.status,'unavailable');
 assert.equal(inspect([row('fixture-other',profile,{provider:'other',alternativeApproved:true})]).selection.status,'unavailable');
 if(pinned)assert.equal(inspect([costly]).selection.status,'unavailable');
 assert.equal(state.revision,0);
});
function handoffFixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const schema of ['core-workspace-schema','core-task-journal','core-task-outbox','core-artifact-handoff'])db.exec(readFileSync(new URL('../evaluation/'+schema+'.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Owner',1),('w2','u2','Other',1); INSERT INTO core_tasks VALUES('producer','u1','w1','r1',1),('consumer','u1','w1','r2',1),('other','u2','w2','r3',1);");
 const producer={userId:'u1',workspaceId:'w1',taskId:'producer'},consumer={userId:'u1',workspaceId:'w1',taskId:'consumer'};
 const journal=createTaskJournal(db),action='research.collect';journal.create(producer,{steps:[{id:'research',capability:'research',action,dependsOn:[]}]});
 journal.create(consumer,{steps:[{id:'forge',capability:'forge',action:'forge.plan',dependsOn:[]}]});
 journal.append(producer,'start',{taskId:'producer',expectedRevision:0,type:'start',stepId:'research',runId:'run',admissionRef:'admit'});
 journal.append(producer,'finish',{taskId:'producer',expectedRevision:1,type:'finish',stepId:'research',runId:'run',receiptRef:'receipt',outcome:'succeeded'});
 const digest=createHash('sha256').update('synthetic content').digest('hex'),ref={artifactId:'artifact',version:1,digest};
 db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run(ref.artifactId,'u1','w1','producer','research',1);
 db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('u1','w1',ref.artifactId,1,'producer',2,digest);
 const handoff=(scope=consumer,r=ref)=>resolveArtifactHandoff(db,{userId:scope.userId,workspaceId:scope.workspaceId,targetTaskId:scope.taskId},r);
 return {db,journal,producer,consumer,ref,handoff};
}
test('UMI context reference from Research to Forge is scoped, not authority or raw content',t=>{
 const f=handoffFixture(t),reference=f.handoff();assert.equal(reference.producerReceiptRef,'receipt');assert.equal(reference.targetTaskId,'consumer');assert.equal(reference.digest,f.ref.digest);assert.ok(Object.isFrozen(reference));assert.doesNotMatch(JSON.stringify(reference),/synthetic content|prompt|authorization/);
 const action='forge.plan',registry=createCoreRegistry([descriptor(action,'execute')]);
 const inspector=createConfiguredTaskModelInspector({forgeModelId:'fixture-sol',policies:[{action,profile:'coding',minQuality:80,allowAlternative:false}]});
 const planner=createScopedTaskPlanning({journal:f.journal,inspector,registry,clock:()=>now,readPolicyInputs(scope,workload){assert.deepEqual(scope,f.consumer);assert.equal(workload.action,action);return {channel:'chat',deadlineAt,maxCostMicroUsd:100,maxSteps:1,allowedPermissions:[action],candidates:[row('fixture-sol','coding'),row('fixture-luna','coding',{allInCostMicroUsd:1})],remainingMicroUsd:100};}});
 const result=planner.inspect({id:'u1'},{workspaceId:'w1',taskId:'consumer',stepId:'forge',requestId:'r2',artifact:reference,modelId:'fixture-luna'});
 assert.equal(result.plan.selection.modelId,'fixture-sol');assert.equal(result.plan.status,'approval_required');assert.equal(f.journal.read(f.consumer).revision,0);assert.equal(f.journal.read(f.producer).revision,2);
});
test('UMI handoff denies owner/workspace mismatch, digest drift and deleted evidence',t=>{
 const f=handoffFixture(t);assert.equal(f.handoff({userId:'u2',workspaceId:'w2',taskId:'other'}),null);assert.equal(f.handoff({...f.consumer,workspaceId:'w2'}),null);assert.equal(f.handoff(f.consumer,{...f.ref,digest:'a'.repeat(64)}),null);f.db.exec('DELETE FROM core_artifacts');assert.equal(f.handoff(),null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('UMI provider evidence binds accepted model and never transfers raw output to context',async()=>{
 const scope={userId:'u1',workspaceId:'w1',taskId:'task'},binding={scope,stepId:'s',runId:'run',operationKey:'task-budget:'+'a'.repeat(64),bindingDigest:'b'.repeat(64),pricingDigest:'c'.repeat(64),modelId:'fixture-luna'};
 const receipt={...scope,...binding,provider:'openai',projectRef:'project',responseId:'resp_fixture',correlation:'d'.repeat(64),inputBound:6,outputBound:4};
 let reads=0, calls=0, raw={object:'response',id:receipt.responseId,model:receipt.modelId,status:'completed',metadata:{bor_dispatch_correlation:receipt.correlation},usage:{input_tokens:4,output_tokens:2,total_tokens:6},output:[{content:'private fixture'}]};
 const service=createOpenAIResponseEvidence({projectRef:'project',readDispatchReceipt:async()=>{reads++;return receipt;},readResponse:async()=>{calls++;return raw;}});
 const result=await service.inspect(binding);assert.deepEqual(result,{status:'terminal_usage_observed',providerStatus:'completed',usage:{inputTokens:4,outputTokens:2,totalTokens:6},authorization:'not_granted'});assert.doesNotMatch(JSON.stringify(result),/private fixture/);assert.equal(reads,2);assert.equal(calls,1);
 raw={...raw,model:'fixture-sol'};assert.equal((await service.inspect(binding)).status,'evidence_unavailable');raw={...raw,model:'fixture-luna',usage:null};assert.equal((await service.inspect(binding)).status,'terminal_usage_unverified');
});
