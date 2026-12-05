import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inspectTaskDeliveryRecovery} from '../evaluation/core-task-recovery.js';
import {createTaskInbox} from '../evaluation/core-task-inbox.js';
const s={userId:'u1',workspaceId:'w1',taskId:'t1'};
// Use actual schema/trigger and consumer, but seed synthetic journal events directly.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-recovery-schema-')),path=join(dir,'test.db'),handles=[];
 t.after(()=>{for(const db of handles)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-task-inbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1); INSERT INTO core_task_journals VALUES ('u1','w1','t1','[]',0);");
 const append=(rev,type)=>{db.exec('BEGIN IMMEDIATE');try{db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?,?)').run('u1','w1','t1',rev,'e'+rev,JSON.stringify({taskId:'t1',expectedRevision:rev-1,type}));db.prepare('UPDATE core_task_journals SET revision=? WHERE user_id=? AND workspace_id=? AND task_id=?').run(rev,'u1','w1','t1');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}};
 return {db,open,append};
}
const audit=db=>inspectTaskDeliveryRecovery(db,s);
test('real outbox trigger and inbox consumer preserve ordered recovery across connections',t=>{
 const {db,open,append}=fixture(t);assert.equal(audit(db).status,'projection_current');append(1,'start');append(2,'finish');
 assert.deepEqual(audit(db).pendingRevisions,[1,2]);const consumer=createTaskInbox(open());assert.equal(consumer.consume(s,1),true);
 const recovered=open();assert.deepEqual(audit(recovered),{status:'projection_pending',journalRevision:2,projectedRevision:1,pendingRevisions:[2]});
 assert.equal(createTaskInbox(recovered).consume(s,1),false);assert.equal(createTaskInbox(recovered).consume(s,2),true);
 assert.equal(audit(db).status,'projection_current');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('transaction failure cannot advance the recovery projection',t=>{
 const {db,append}=fixture(t);append(1,'start');db.exec("CREATE TRIGGER reject_ack BEFORE UPDATE ON core_task_outbox BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
 assert.throws(()=>createTaskInbox(db).consume(s,1),/synthetic_failure/);assert.deepEqual(audit(db).pendingRevisions,[1]);
 assert.equal(db.prepare('SELECT count(*) AS n FROM core_task_inbox').get().n,0);
});
test('missing outbox and legacy synthetic receipt require reconciliation',t=>{
 const {db,append}=fixture(t);append(1,'start');append(2,'finish');db.exec("UPDATE core_task_outbox SET receipt_ref='inbox-v1:1' WHERE revision=1");
 assert.equal(audit(db).status,'reconciliation_required');db.exec('UPDATE core_task_outbox SET receipt_ref=NULL; DELETE FROM core_task_outbox WHERE revision=2;');
 assert.equal(audit(db).status,'reconciliation_required');
});
test('owner deletion cascades and recovery never exposes another owner',t=>{
 const {db,append}=fixture(t);append(1,'start');createTaskInbox(db).consume(s,1);
 assert.throws(()=>inspectTaskDeliveryRecovery(db,{...s,userId:'u2',workspaceId:'w2'}),/journal_not_found/);
 db.exec("DELETE FROM users WHERE id='u1'");assert.throws(()=>audit(db),/journal_not_found/);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
