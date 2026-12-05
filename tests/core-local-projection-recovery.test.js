import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {syncLocalTaskProjection} from '../evaluation/core-local-projection-recovery.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-projection-')),path=join(dir,'journal.sqlite'),handles=[];
 t.after(()=>{for(const db of handles)if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-task-inbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 const journal=createTaskJournal(db);
 journal.create(scope,{steps:[{id:'inspect',capability:'studio',action:'studio.inspect_research',dependsOn:[]}]});
 journal.create({userId:'u2',workspaceId:'w2',taskId:'t2'},{steps:[{id:'other',capability:'agent',action:'agent.plan',dependsOn:[]}]});
 const start=()=>journal.append(scope,'start',{taskId:'t1',expectedRevision:0,type:'start',stepId:'inspect',runId:'run',admissionRef:'admit'});
 const finish=(outcome='succeeded')=>journal.append(scope,'finish',{taskId:'t1',expectedRevision:1,type:'finish',stepId:'inspect',runId:'run',receiptRef:'receipt',outcome});
 return {db,open,journal,start,finish};
}
const sync=(db,expectedRevision,limit=16)=>syncLocalTaskProjection(db,session,{workspaceId:'w1',taskId:'t1',expectedRevision},{limit});
test('bounded catch-up survives reopen and does not add journal events',t=>{
 const f=fixture(t);f.start();f.finish();
 const first=sync(f.db,2,1);assert.deepEqual(first,{taskId:'t1',journalRevision:2,projectedRevision:1,status:'projection_pending',taskStatus:'succeeded',consumed:1,pendingCount:1,execution:'not_authorized'});
 f.db.close();const db=f.open();assert.equal(sync(db,2).consumed,1);const again=sync(db,2);assert.equal(again.consumed,0);assert.equal(again.status,'projection_current');
 assert.equal(createTaskJournal(db).read(scope).revision,2);assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,2);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('running and uncertain tasks remain held even when their projection is current',t=>{
 const f=fixture(t);f.start();assert.equal(sync(f.db,1).execution,'await_execution_evidence');f.finish('uncertain');const result=sync(f.db,2);
 assert.equal(result.status,'projection_current');assert.equal(result.execution,'reconciliation_required');assert.equal(result.taskStatus,'reconciliation_required');assert.equal(f.journal.read(scope).revision,2);
});
test('wrong scope, stale revision and invalid bound do not consume',t=>{
 const f=fixture(t);f.start();assert.throws(()=>sync(f.db,0),/stale_revision/);assert.throws(()=>sync(f.db,1,33),/invalid_projection_target/);
 assert.throws(()=>syncLocalTaskProjection(f.db,null,{workspaceId:'w1',taskId:'t1',expectedRevision:1}),/authentication_required/);
 assert.throws(()=>syncLocalTaskProjection(f.db,{id:'u2'},{workspaceId:'w1',taskId:'t1',expectedRevision:1}),/journal_not_found/);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);
});
test('corrupt delivery and invalid journal events fail before projection',t=>{
 const f=fixture(t);f.start();f.db.exec("UPDATE core_task_outbox SET receipt_ref='foreign-ack'");assert.throws(()=>sync(f.db,1),/projection_reconciliation_required/);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);
 f.db.exec("UPDATE core_task_outbox SET receipt_ref=NULL; UPDATE core_task_events SET event_json='{}'");assert.throws(()=>sync(f.db,1),/invalid_event/);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);
});
test('failed second acknowledgement rolls back that event and a retry catches up once',t=>{
 const f=fixture(t);f.start();f.finish();f.db.exec("CREATE TRIGGER reject_second BEFORE UPDATE ON core_task_outbox WHEN NEW.revision=2 BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END");
 assert.throws(()=>sync(f.db,2),/synthetic_failure/);assert.equal(f.db.prepare('SELECT revision FROM core_task_projection').get().revision,1);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,1);
 f.db.exec('DROP TRIGGER reject_second');assert.equal(sync(f.db,2).consumed,1);assert.equal(sync(f.db,2).consumed,0);assert.equal(f.journal.read(scope).revision,2);
});
