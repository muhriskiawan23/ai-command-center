import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
import {createTaskInbox} from '../evaluation/core-task-inbox.js';
const s={userId:'u1',workspaceId:'w1',taskId:'t1'};
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-inbox-')),path=join(dir,'test.db'),handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-task-inbox.sql']) db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const j=createTaskJournal(db);j.create(s,{steps:[{id:'a',capability:'research',action:'research.example',dependsOn:[]}]});
 j.append(s,'e1',{taskId:'t1',expectedRevision:0,type:'start',stepId:'a',runId:'run1',admissionRef:'admit1'});
 j.append(s,'e2',{taskId:'t1',expectedRevision:1,type:'finish',stepId:'a',runId:'run1',receiptRef:'receipt1',outcome:'succeeded'});
 return {db,open,inbox:createTaskInbox(db),outbox:createTaskOutbox(db)};
}
test('projection and ack commit together, duplicate delivery is a no-op after reconnect',t=>{
 const {inbox,outbox,open}=fixture(t);assert.equal(inbox.consume(s,1),true);
 const recovered=createTaskInbox(open());assert.equal(recovered.consume(s,1),false);
 assert.deepEqual(recovered.read(s),{revision:1,eventType:'start'});
 assert.deepEqual(outbox.pending(s).map(e=>e.revision),[2]);
 assert.equal(recovered.consume(s,2),true);assert.deepEqual(recovered.read(s),{revision:2,eventType:'finish'});assert.deepEqual(outbox.pending(s),[]);
});
test('out-of-order and cross-owner delivery fail closed',t=>{
 const {inbox}=fixture(t);assert.throws(()=>inbox.consume(s,2),/out_of_order/);
 const wrong={...s,userId:'u2',workspaceId:'w2'};assert.throws(()=>inbox.consume(wrong,1),/outbox_not_found/);assert.equal(inbox.read(wrong),null);assert.equal(inbox.read(s),null);
});
test('ack failure rolls back inbox and projection',t=>{
 const {db,inbox,outbox}=fixture(t);db.exec("CREATE TRIGGER fail_ack BEFORE UPDATE ON core_task_outbox BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
 assert.throws(()=>inbox.consume(s,1),/synthetic_failure/);assert.equal(inbox.read(s),null);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);assert.equal(outbox.pending(s).length,2);
});
test('legacy synthetic ack and inconsistent inbox cannot masquerade as consumer receipt',t=>{
 const {db,inbox,outbox}=fixture(t);outbox.acknowledgeSynthetic(s,1,'inbox-v1:1');assert.throws(()=>inbox.consume(s,1),/unverified_ack/);
 db.exec("UPDATE core_task_outbox SET receipt_ref=NULL WHERE revision=1");inbox.consume(s,1);inbox.consume(s,2);
 db.exec('DELETE FROM core_task_inbox WHERE revision=1');assert.throws(()=>inbox.consume(s,2),/projection_inconsistent/);
});
test('account deletion cascades local consumer records',t=>{
 const {db,inbox}=fixture(t);inbox.consume(s,1);db.exec("DELETE FROM users WHERE id='u1'");
 assert.equal(inbox.read(s),null);assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('audited journal head is fenced inside consume; stale callers cannot acknowledge',t=>{
 const {db,inbox,outbox,open}=fixture(t);
 const other=createTaskInbox(open());
 assert.throws(()=>other.consume(s,1,{expectedJournalRevision:1}),/stale_revision/);
 assert.throws(()=>other.consume(s,2,{expectedJournalRevision:1}),/invalid_journal_revision/);
 assert.equal(inbox.read(s),null);
 assert.deepEqual(outbox.pending(s).map(e=>e.revision),[1,2]);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);
 assert.equal(other.consume(s,1,{expectedJournalRevision:2}),true);
 assert.equal(other.consume(s,1,{expectedJournalRevision:2}),false);
 assert.equal(other.consume(s,2,{expectedJournalRevision:2}),true);
});


test('audited recovery rejects same-head prefix corruption and rolls back writes',t=>{
 for(const sql of ["UPDATE core_task_outbox SET receipt_ref='wrong' WHERE revision=1","UPDATE core_task_projection SET event_type='finish'","UPDATE core_task_events SET event_json='{}' WHERE revision=1","CREATE TRIGGER corrupt_prefix AFTER UPDATE ON core_task_outbox WHEN NEW.revision=2 BEGIN UPDATE core_task_outbox SET receipt_ref='wrong' WHERE revision=1; END"]){
  const {db,inbox}=fixture(t);
  const consume=revision=>inbox.consume(s,revision,{expectedJournalRevision:2});
  assert.equal(consume(1),true);
  db.exec(sql);
  const snapshot=()=>['core_task_events','core_task_outbox','core_task_inbox','core_task_projection'].map(name=>db.prepare('SELECT * FROM '+name+' ORDER BY revision').all());
  const before=snapshot();
  assert.throws(()=>consume(2),/projection_reconciliation_required/);
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }
});
test('audited duplicate acknowledgement rejects inconsistent projection',t=>{
 const {db,inbox}=fixture(t);
 const consume=revision=>inbox.consume(s,revision,{expectedJournalRevision:2});
 assert.equal(consume(1),true);
 db.exec("UPDATE core_task_projection SET event_type='finish'");
 assert.throws(()=>consume(1),/projection_reconciliation_required/);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,1);
});
