import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createScopedTaskPlanning} from '../evaluation/core-scoped-task-planning.js';
import {createConfiguredTaskModelInspector} from '../src/core/task-model-config.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const session={id:'u1'};
const actions=['research.synthesize','studio.compose','forge.plan'];
const profiles=['research_synthesis','deep_reasoning','coding'];
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-scoped-journal-')),path=join(dir,'task.db'),handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db);
 journal.create(scope,{steps:actions.map((action,i)=>({id:'s'+i,capability:action.split('.')[0],action,dependsOn:i?['s'+(i-1)]:[]}))});
 const registry=createCoreRegistry(actions.map((key,i)=>({key,effect:i===2?'execute':'read',dataClass:'private',permission:key,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20})));
 const inspector=createConfiguredTaskModelInspector({forgeModelId:'fixture-sol',policies:actions.map((action,i)=>({action,profile:profiles[i],minQuality:80,allowAlternative:false}))});
 const candidates=profiles.flatMap(qualityCapability=>['fixture-luna','fixture-sol'].map(id=>({id,provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability,quality:90,evidenceExpiresAt:180,allInCostMicroUsd:id==='fixture-luna'?1:10,estimatedLatencyMs:20})));
 // Model selector requires unique provider/model identities; only expose the
 // independently measured candidates for the workload being inspected.
 let policyReads=0;
 const service=()=>createScopedTaskPlanning({journal:createTaskJournal(open()),inspector,registry,clock:()=>100,readPolicyInputs(s,workload){policyReads++;assert.deepEqual(s,scope);const profile=profiles[actions.indexOf(workload.action)];assert.ok(profile);assert.equal(workload.expectedRevision,journal.read(scope).revision);return {channel:'chat',deadlineAt:200,maxCostMicroUsd:40,maxSteps:3,allowedPermissions:actions,candidates:candidates.filter(c=>c.qualityCapability===profile),remainingMicroUsd:30};}});
 const inspect=(svc,i,s=session,extra={})=>svc.inspect(s,{workspaceId:'w1',taskId:'t1',requestId:'r1',stepId:'s'+i,...extra});
 const append=(type,i,extra={})=>{const rev=journal.read(scope).revision;return journal.append(scope,'e'+rev,{taskId:'t1',expectedRevision:rev,type,stepId:'s'+i,...extra});};
 const start=i=>append('start',i,{runId:'run'+i,admissionRef:'admit'+i});
 const finish=(i,outcome='succeeded')=>append('finish',i,{runId:'run'+i,receiptRef:'receipt'+i,outcome});
 return {db,journal,service,inspect,start,finish,policyReads:()=>policyReads};
}
test('real journal dependency progression and restart preserve revision, pin and approval gate',t=>{
 const f=fixture(t),svc=f.service();
 assert.equal(f.inspect(svc,1).plan.selection,null);
 const research=f.inspect(svc,0);assert.equal(research.plan.expectedRevision,0);assert.equal(research.plan.selection.modelId,'fixture-luna');
 f.start(0);assert.equal(f.inspect(svc,0).plan.status,'wait_for_running');f.finish(0);
 const recovered=f.service(),studio=f.inspect(recovered,1);assert.equal(studio.plan.expectedRevision,2);assert.equal(studio.plan.selection.modelId,'fixture-luna');
 f.start(1);f.finish(1);const forge=f.inspect(recovered,2);assert.equal(forge.plan.expectedRevision,4);assert.equal(forge.plan.status,'approval_required');assert.equal(forge.plan.selection.modelId,'fixture-sol');
 assert.equal(f.journal.read(scope).revision,4);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,4);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('real journal rejects cross-owner and cross-workspace before model policy read',t=>{
 const f=fixture(t),svc=f.service();assert.throws(()=>f.inspect(svc,0,{id:'u2'}),/journal_not_found/);assert.throws(()=>f.inspect(svc,0,session,{workspaceId:'w2'}),/journal_not_found/);assert.equal(f.policyReads(),0);
});
test('uncertain effect blocks dependent model planning after restart',t=>{
 const f=fixture(t);f.start(0);f.finish(0,'uncertain');const r=f.inspect(f.service(),1);assert.equal(r.plan.status,'reconciliation_required');assert.equal(r.plan.selection,null);assert.equal(r.plan.expectedRevision,2);
});
