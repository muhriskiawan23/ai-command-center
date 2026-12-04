import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
const plan={steps:[{id:'a',capability:'research',action:'research.example',dependsOn:[]}]};
const start={type:'start',taskId:'t1',expectedRevision:0,stepId:'a',runId:'run-a',admissionRef:'admit-a'};
const finish={type:'finish',taskId:'t1',expectedRevision:1,stepId:'a',runId:'run-a',receiptRef:'receipt-a',outcome:'succeeded'};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-outbox-'));const path=join(dir,'test.db');const handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db);journal.create(scope,plan);return {db,journal,outbox:createTaskOutbox(db),open};
}
test('journal event and metadata-only outbox commit together; duplicate append creates no extra event',t=>{
 const {journal,outbox}=fixture(t);journal.append(scope,'e1',start);journal.append(scope,'e1',start);
 assert.deepEqual(outbox.pending(scope),[{version:1,kind:'task.state_changed',taskId:'t1',revision:1}]);
});
test('outbox insertion failure rolls back journal state and event',t=>{
 const {db,journal,outbox}=fixture(t);
 db.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON core_task_outbox BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
 assert.throws(()=>journal.append(scope,'e1',start),/synthetic_failure/);
 assert.equal(journal.read(scope).revision,0);assert.deepEqual(outbox.pending(scope),[]);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
});
test('ordered pending events survive new connection and synthetic ack is idempotent',t=>{
 const {journal,open}=fixture(t);journal.append(scope,'e1',start);journal.append(scope,'e2',finish);
 const outbox=createTaskOutbox(open());assert.deepEqual(outbox.pending(scope).map(x=>x.revision),[1,2]);
 assert.throws(()=>outbox.acknowledgeSynthetic(scope,2,'r2'),/out_of_order/);
 assert.equal(outbox.acknowledgeSynthetic(scope,1,'r1'),true);assert.equal(outbox.acknowledgeSynthetic(scope,1,'r1'),false);
 assert.throws(()=>outbox.acknowledgeSynthetic(scope,1,'other'),/receipt_conflict/);
 assert.deepEqual(outbox.pending(scope).map(x=>x.revision),[2]);
 assert.throws(()=>outbox.acknowledgeSynthetic(scope,2,'r1'),/UNIQUE/);
 assert.equal(outbox.acknowledgeSynthetic(scope,2,'r2'),true);assert.deepEqual(outbox.pending(scope),[]);
});
test('outbox reads and acknowledgments remain scoped and bounded',t=>{
 const {journal,outbox}=fixture(t);journal.append(scope,'e1',start);
 const wrong={...scope,userId:'u2',workspaceId:'w2'};
 assert.deepEqual(outbox.pending(wrong),[]);assert.throws(()=>outbox.acknowledgeSynthetic(wrong,1,'r1'),/outbox_not_found/);
 assert.throws(()=>outbox.pending(scope,65),/invalid_limit/);assert.equal(outbox.pending(scope).length,1);
});
test('offline account deletion removes associated outbox and journal rows',t=>{
 const {db,journal,outbox}=fixture(t);journal.append(scope,'e1',start);
 db.exec("DELETE FROM users WHERE id='u1'");assert.deepEqual(outbox.pending(scope),[]);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
