import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {inspectTaskReadiness} from '../src/core/task-scheduler.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const step=(capability='agent',action=capability+'.fixture',id='a')=>({id,capability,action,dependsOn:[]});
function fixture(t,steps=[step()]){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1');");
 for(const n of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+n,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db);journal.create(scope,{steps});
 const event=(type,fields={},expectedRevision=journal.read(scope).revision)=>({taskId:scope.taskId,expectedRevision,type,...fields});
 const wait=()=>journal.append(scope,'wait',event('wait_for_approval',{stepId:'a'}));
 const observe=()=>journal.append(scope,'observed',event('approval_observed',{stepId:'a',approvalRef:'unverified-reference'}));
 const start=(stepId='a')=>event('start',{stepId,runId:'run-'+stepId,admissionRef:'admit-'+stepId});
 const counts=()=>['core_task_events','core_task_outbox'].map(n=>db.prepare('SELECT count(*) n FROM '+n).get().n);
 return {db,journal,event,wait,observe,start,counts};
}
for(const capability of ['agent','research','studio'])test(capability+' observed approval reference does not admit generic start',t=>{
 const f=fixture(t,[step(capability)]);f.wait();f.observe();const before=f.journal.read(scope),start=f.start();
 const result=inspectTaskReadiness({context:{version:1,channel:'chat',principal:{kind:'user',subjectId:'u1'},workspaceId:'w1',taskId:'t1',deadlineAt:200,maxCostMicroUsd:0,maxSteps:1},state:before,registry:{get:()=>({version:1,key:capability+'.fixture',permission:'allow',inputSchemaId:'in',outputSchemaId:'out',dataClass:'private',effect:'execute',requiresApproval:true,maxCostMicroUsd:0})},now:100,allowedPermissions:['allow']});
 assert.equal(result.steps[0].disposition,'approval_verification_required');
 assert.throws(()=>f.journal.append(scope,'start',start),/approval_adapter_required/);assert.deepEqual(f.journal.read(scope),before);assert.deepEqual(f.counts(),[2,2]);
});
test('historical unverified approved start remains readable but cannot be retried',t=>{
 const f=fixture(t);f.wait();f.observe();const start=f.start();
 f.db.prepare('UPDATE core_task_journals SET revision=3').run();f.db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1','t1',3,'legacy-start',JSON.stringify(start));
 const before=f.journal.read(scope);assert.equal(before.status,'running');assert.throws(()=>f.journal.append(scope,'legacy-start',start),/approval_adapter_required/);assert.deepEqual(f.journal.read(scope),before);assert.deepEqual(f.counts(),[3,3]);
});
test('non-approved read bookkeeping remains compatible and idempotent',t=>{const f=fixture(t,[step('agent','agent.github_read')]);const start=f.start();assert.equal(f.journal.append(scope,'start',start).status,'running');assert.equal(f.journal.append(scope,'start',start).revision,1);assert.equal(f.journal.append(scope,'finish',f.event('finish',{stepId:'a',runId:'run-a',receiptRef:'receipt-a',outcome:'succeeded'})).status,'succeeded');assert.deepEqual(f.counts(),[2,2]);});
test('pending approval does not block independent task bookkeeping or owner cancellation',t=>{const f=fixture(t,[step(),step('research','research.fixture','b')]);f.wait();f.observe();assert.equal(f.journal.append(scope,'start-b',f.start('b')).status,'running');assert.equal(f.journal.append(scope,'cancel',f.event('cancel_requested')).status,'stopping');assert.equal(f.journal.read(scope).steps.find(s=>s.id==='a').status,'blocked');});
