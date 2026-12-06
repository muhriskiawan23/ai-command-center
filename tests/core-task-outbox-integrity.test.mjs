import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {rehearseRecoveryPilotSchema} from '../evaluation/core-recovery-pilot-schema.mjs';
import {createTaskOutbox,captureTaskOutboxAppend,assertEmptyTaskOutbox} from '../evaluation/core-task-outbox.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1'),('u2');");
 db.exec(read('migrations/0002_daily_usage.sql'));db.exec(read('evaluation/core-workspace-schema.sql'));
 const journal=read('evaluation/core-task-journal.sql');db.exec(journal.slice(0,journal.indexOf('CREATE TABLE core_task_budget_policies (')));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1),('w2','u2','Other',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 rehearseRecoveryPilotSchema(db);
 db.exec("INSERT INTO core_task_journals VALUES('u1','w1','t1','[]',3),('u2','w2','t2','[]',0);");
 for(let i=1;i<=3;i++)db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1','t1',i,'e'+i,'{}');
 const outbox=createTaskOutbox(db),pending=()=>outbox.pending(scope),ack=(i,r='r'+i)=>outbox.acknowledgeSynthetic(scope,i,r);
 const rows=()=>db.prepare('SELECT revision,receipt_ref FROM core_task_outbox ORDER BY revision').all();
 return {db,outbox,pending,ack,rows};
}
test('ordered acknowledgements and idempotent replay remain compatible',t=>{const f=fixture(t);assert.deepEqual(f.pending().map(x=>x.revision),[1,2,3]);assert.throws(()=>f.ack(2),/out_of_order/);assert.equal(f.ack(1),true);assert.equal(f.ack(1),false);assert.throws(()=>f.ack(1,'different'),/receipt_conflict/);assert.equal(f.ack(2),true);assert.equal(f.ack(3),true);assert.deepEqual(f.pending(),[]);});
test('missing first outbox row denies pending and later acknowledgement',t=>{const f=fixture(t);f.db.exec('DELETE FROM core_task_outbox WHERE revision=1');const before=f.rows();assert.throws(f.pending,/outbox_inconsistent/);assert.throws(()=>f.ack(2),/outbox_inconsistent/);assert.deepEqual(f.rows(),before);});
test('event deletion and cascade cannot disguise incomplete history',t=>{const f=fixture(t);f.db.exec('DELETE FROM core_task_events WHERE revision=3');assert.throws(f.pending,/outbox_inconsistent/);assert.throws(()=>f.ack(1),/outbox_inconsistent/);});
test('existing out-of-order receipt blocks consumer and replay',t=>{const f=fixture(t);f.db.exec("UPDATE core_task_outbox SET receipt_ref='r2' WHERE revision=2");const before=f.rows();assert.throws(f.pending,/outbox_inconsistent/);assert.throws(()=>f.ack(2),/outbox_inconsistent/);assert.deepEqual(f.rows(),before);});
test('journal revision drift prevents ack even with contiguous events',t=>{const f=fixture(t);f.db.exec('UPDATE core_task_journals SET revision=2 WHERE task_id=\'t1\'');assert.throws(f.pending,/outbox_inconsistent/);assert.throws(()=>f.ack(1),/outbox_inconsistent/);});
test('corrupt receipt format is not accepted as a completed prefix',t=>{const f=fixture(t);f.db.exec("UPDATE core_task_outbox SET receipt_ref='bad receipt' WHERE revision=1");assert.throws(f.pending,/outbox_inconsistent/);assert.throws(()=>f.ack(2),/outbox_inconsistent/);});
test('scope isolation and empty journal compatibility',t=>{const f=fixture(t);assert.deepEqual(f.outbox.pending({userId:'u2',workspaceId:'w2',taskId:'t2'}),[]);assert.deepEqual(f.outbox.pending({...scope,userId:'u2'}),[]);assert.throws(()=>f.outbox.acknowledgeSynthetic({...scope,userId:'u2'},1,'r1'),/outbox_not_found/);assert.deepEqual(f.pending().map(x=>x.revision),[1,2,3]);});
test('ack trigger tampering rolls back mutation',t=>{const f=fixture(t);f.db.exec('CREATE TRIGGER tamper_ack AFTER UPDATE OF receipt_ref ON core_task_outbox BEGIN DELETE FROM core_task_outbox WHERE revision=2; END;');const before=f.rows();assert.throws(()=>f.ack(1),/outbox_inconsistent/);assert.deepEqual(f.rows(),before);});

function appendWithFence(f,{eventId='e4',eventJson='{}'}={}){
 f.db.exec('BEGIN IMMEDIATE');
 try{
  const verify=captureTaskOutboxAppend(f.db,scope,3);
  f.db.exec("UPDATE core_task_journals SET revision=4 WHERE task_id='t1'");
  f.db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?,?)').run('u1','w1','t1',4,eventId,eventJson);
  verify(eventId,eventJson);
  f.db.exec('COMMIT');
 }catch(error){f.db.exec('ROLLBACK');throw error;}
}
test('writer fence accepts exactly one new unacknowledged event and preserves prior receipts',t=>{const f=fixture(t);f.ack(1);appendWithFence(f);assert.deepEqual(f.pending().map(x=>x.revision),[2,3,4]);assert.equal(f.rows()[0].receipt_ref,'r1');});
test('writer fence rolls back absent trigger',t=>{const f=fixture(t);f.db.exec('DROP TRIGGER core_task_event_outbox');const before=f.rows();assert.throws(()=>appendWithFence(f),/outbox_inconsistent/);assert.deepEqual(f.rows(),before);assert.equal(f.db.prepare("SELECT revision FROM core_task_journals WHERE task_id='t1'").get().revision,3);});
test('writer fence rolls back auto-acknowledgement',t=>{const f=fixture(t);for(let i=1;i<=3;i++)f.ack(i);f.db.exec("CREATE TRIGGER fake_ack AFTER INSERT ON core_task_outbox BEGIN UPDATE core_task_outbox SET receipt_ref='fake' WHERE revision=NEW.revision; END");const before=f.rows();assert.throws(()=>appendWithFence(f),/outbox_append_conflict/);assert.deepEqual(f.rows(),before);});
test('writer fence rolls back prior receipt drift',t=>{const f=fixture(t);f.ack(1);f.db.exec("CREATE TRIGGER change_prior AFTER INSERT ON core_task_outbox BEGIN UPDATE core_task_outbox SET receipt_ref='changed' WHERE revision=1; END");const before=f.rows();assert.throws(()=>appendWithFence(f),/outbox_append_conflict/);assert.deepEqual(f.rows(),before);});
test('writer fence rolls back new event payload drift',t=>{const f=fixture(t);f.db.exec("CREATE TRIGGER change_payload AFTER INSERT ON core_task_events WHEN NEW.revision=4 BEGIN UPDATE core_task_events SET event_json='changed' WHERE revision=4; END");const before=f.rows();assert.throws(()=>appendWithFence(f),/outbox_append_conflict/);assert.deepEqual(f.rows(),before);});
test('writer fence rejects a pre-existing history gap before append',t=>{const f=fixture(t);f.db.exec('DELETE FROM core_task_outbox WHERE revision=1');assert.throws(()=>appendWithFence(f),/outbox_inconsistent/);assert.equal(f.db.prepare("SELECT revision FROM core_task_journals WHERE task_id='t1'").get().revision,3);});
test('empty outbox assertion requires schema and rejects existing history',t=>{const f=fixture(t);assert.doesNotThrow(()=>assertEmptyTaskOutbox(f.db,{userId:'u2',workspaceId:'w2',taskId:'t2'}));assert.throws(()=>assertEmptyTaskOutbox(f.db,scope),/outbox_append_conflict/);assert.throws(()=>assertEmptyTaskOutbox(f.db,{...scope,taskId:'missing'}),/outbox_append_conflict/);f.db.exec('DROP TRIGGER core_task_event_outbox; DROP TABLE core_task_outbox');assert.throws(()=>assertEmptyTaskOutbox(f.db,{userId:'u2',workspaceId:'w2',taskId:'t2'}),/no such table/);});
