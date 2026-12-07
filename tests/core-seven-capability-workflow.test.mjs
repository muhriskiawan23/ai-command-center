// Offline orchestration acceptance: no model, connector or scheduled action is executed.
// Recorded successful synthetic reads are not evidence of live capability availability.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCoreContext} from '../src/core/contracts.js';
import {createCoreRegistry} from '../src/core/registry.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
import {readCoreMemory} from '../src/core/memory-bridge.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
import {createTaskInbox} from '../evaluation/core-task-inbox.js';
import {verifyArtifactHandoffContent} from '../evaluation/core-artifact-handoff.js';
const plan=[
 {id:'chat',capability:'chat',action:'chat.prepare',dependsOn:[]},
 {id:'memory',capability:'memory',action:'memory.read',dependsOn:['chat']},
 {id:'research',capability:'research',action:'research.collect',dependsOn:['memory']},
 {id:'studio',capability:'studio',action:'studio.preview',dependsOn:['research']},
 {id:'agent',capability:'agent',action:'agent.plan',dependsOn:['studio']},
 {id:'automation',capability:'automations',action:'automations.preview',dependsOn:['agent']},
 {id:'forge',capability:'forge',action:'forge.merge',dependsOn:['automation']}
];
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const schema of ['core-workspace-schema','core-task-journal','core-task-outbox','core-task-inbox','core-artifact-handoff','core-approval'])db.exec(readFileSync(new URL('../evaluation/'+schema+'.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Owner',1),('w2','u2','Other',1); INSERT INTO core_tasks VALUES('workflow','u1','w1','r1',1),('other-workflow','u2','w2','r2',1);");
 const scope={userId:'u1',workspaceId:'w1',taskId:'workflow'},other={userId:'u2',workspaceId:'w2',taskId:'other-workflow'};
 const journal=createTaskJournal(db),outbox=createTaskOutbox(db),inbox=createTaskInbox(db);
 journal.create(scope,{steps:plan});journal.create(other,{steps:plan});
 const context=createCoreContext({principal:{kind:'user',subjectId:'u1'},channel:'chat',workspaceId:'w1',taskId:'workflow',requestId:'r1',deadlineAt:200,maxSteps:7,maxCostMicroUsd:0},100);
 const registry=createCoreRegistry(plan.map(s=>({key:s.action,effect:s.capability==='forge'?'write':'read',dataClass:'private',permission:s.action,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:0})));
 const inspect=(permissions=plan.map(s=>s.action))=>inspectTaskReadiness({context,state:journal.read(scope),registry,now:150,allowedPermissions:permissions});
 const event=(type,patch={})=>({taskId:scope.taskId,expectedRevision:journal.read(scope).revision,type,...patch});
 const append=(type,patch={})=>{const e=event(type,patch);return journal.append(scope,'event-'+e.expectedRevision,e);};
 const start=stepId=>append('start',{stepId,runId:'run-'+stepId,admissionRef:'synthetic-'+stepId});
 const finish=(stepId,outcome='succeeded')=>append('finish',{stepId,runId:'run-'+stepId,receiptRef:'receipt-'+stepId,outcome});
 const syntheticRead=stepId=>{
  assert.deepEqual(inspect().steps.map(x=>[x.stepId,x.disposition]),[[stepId,'admission_required']]);
  start(stepId);assert.equal(inspect().status,'wait_for_running');return finish(stepId);
 };
 return {db,scope,other,journal,outbox,inbox,inspect,event,append,start,finish,syntheticRead};
}
test('one scoped seven-capability plan projects six synthetic read steps and pauses Forge for approval',async t=>{
 const f=fixture(t);f.syntheticRead('chat');
 const memory=await readCoreMemory({principal:{kind:'user',subjectId:'u1'},readState:async id=>{
  assert.equal(id,'u1');return {available:true,enabled:true,items:[{content:'synthetic preference'}]};
 },reauthorize:async id=>id==='u1',renderContext:items=>items[0].content});
 assert.equal(memory.context,'synthetic preference');f.syntheticRead('memory');
 const research=f.syntheticRead('research'),bytes=Buffer.from('synthetic research output'),digest=createHash('sha256').update(bytes).digest('hex');
 f.db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run('a1','u1','w1','workflow','research',1);
 f.db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('u1','w1','a1',1,'workflow',research.revision,digest);
 const ref={artifactId:'a1',version:1,digest},scope={...f.scope,targetTaskId:'workflow'};
 const proof=await verifyArtifactHandoffContent(f.db,scope,ref,{readBytes:async input=>{assert.equal(input.userId,'u1');return bytes;}});
 assert.equal(proof.contentVerified,true);assert.equal(proof.authorization,'not_granted');
 assert.equal(await verifyArtifactHandoffContent(f.db,{...f.other,targetTaskId:'workflow'},ref,{readBytes:()=>{throw Error('foreign read');}}),null);
 f.syntheticRead('studio');f.syntheticRead('agent');f.syntheticRead('automation');
 assert.equal(f.inspect().steps[0].disposition,'approval_required');
 f.append('wait_for_approval',{stepId:'forge'});
 assert.throws(()=>f.start('forge'),/forge_approval_required/);
 const state=f.journal.read(f.scope);assert.equal(state.status,'awaiting_approval');assert.equal(state.revision,13);
 assert.equal(state.steps.filter(x=>x.status==='succeeded').length,6);
 assert.equal(f.journal.read(f.other).revision,0);
 for(const row of f.outbox.pending(f.scope)){
  assert.equal(f.inbox.consume(f.scope,row.revision,{expectedJournalRevision:13}),true);
  assert.equal(f.inbox.consume(f.scope,row.revision,{expectedJournalRevision:13}),false);
 }
 assert.deepEqual(f.inbox.read(f.scope),{revision:13,eventType:'wait_for_approval'});
 assert.equal(f.inbox.read(f.other),null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('uncertain research receipt blocks all downstream capabilities and prevents automatic retry',t=>{
 const f=fixture(t);f.syntheticRead('chat');f.syntheticRead('memory');
 f.start('research');f.finish('research','uncertain');
 const state=f.journal.read(f.scope);
 assert.equal(f.inspect().status,'reconciliation_required');
 for(const id of ['studio','agent','automation','forge'])assert.equal(state.steps.find(x=>x.id===id).status,'blocked');
 assert.throws(()=>f.start('research'),/task_terminal/);
 assert.equal(f.journal.read(f.other).revision,0);
});
test('permission loss prevents downstream capability admission classification',t=>{
 const f=fixture(t);f.syntheticRead('chat');f.syntheticRead('memory');
 assert.deepEqual(f.inspect([]).steps.map(x=>[x.stepId,x.disposition]),[['research','permission_required']]);
 assert.equal(f.journal.read(f.scope).revision,4);
});
