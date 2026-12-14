import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {inspectTaskDeliveryRecovery} from '../evaluation/core-task-recovery.js';
const s={userId:'u1',workspaceId:'w1',taskId:'t1'};
function fixture(t,head=2){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const scope='user_id TEXT,workspace_id TEXT,task_id TEXT';
  db.exec(`CREATE TABLE core_task_journals(${scope},revision INTEGER);
    CREATE TABLE core_task_events(${scope},revision INTEGER,event_json TEXT);
    CREATE TABLE core_task_outbox(${scope},revision INTEGER,receipt_ref TEXT);
    CREATE TABLE core_task_inbox(${scope},revision INTEGER);
    CREATE TABLE core_task_projection(${scope},revision INTEGER,event_type TEXT);`);
  db.prepare('INSERT INTO core_task_journals VALUES (?,?,?,?)').run('u1','w1','t1',head);
  for(let rev=1;rev<=head;rev++){
    db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?)').run('u1','w1','t1',rev,JSON.stringify({taskId:'t1',expectedRevision:rev-1,type:rev===1?'start':'finish'}));
    db.prepare('INSERT INTO core_task_outbox VALUES (?,?,?,?,NULL)').run('u1','w1','t1',rev);
  }
  return db;
}
const audit=db=>inspectTaskDeliveryRecovery(db,s);
const ack=(db,rev)=>{
  db.prepare('INSERT INTO core_task_inbox VALUES (?,?,?,?)').run('u1','w1','t1',rev);
  db.prepare('UPDATE core_task_outbox SET receipt_ref=? WHERE revision=?').run('inbox-v1:'+rev,rev);
  db.exec('DELETE FROM core_task_projection');
  db.prepare('INSERT INTO core_task_projection VALUES (?,?,?,?,?)').run('u1','w1','t1',rev,rev===1?'start':'finish');
};
test('empty journal and ordered pending prefix are classified without writes',t=>{
  assert.deepEqual(audit(fixture(t,0)),{status:'projection_current',journalRevision:0,projectedRevision:0,pendingRevisions:[]});
  const db=fixture(t);assert.deepEqual(audit(db).pendingRevisions,[1,2]);ack(db,1);
  assert.deepEqual(audit(db),{status:'projection_pending',journalRevision:2,projectedRevision:1,pendingRevisions:[2]});
  ack(db,2);assert.equal(audit(db).status,'projection_current');
});
for(const sql of ["DELETE FROM core_task_events WHERE revision=1","DELETE FROM core_task_outbox WHERE revision=2","UPDATE core_task_outbox SET receipt_ref='inbox-v1:1' WHERE revision=1","UPDATE core_task_events SET event_json='bad' WHERE revision=2"]){
  test('corrupt delivery is held: '+sql,t=>{const db=fixture(t);db.exec(sql);assert.deepEqual(audit(db),{status:'reconciliation_required',pendingRevisions:[]});});
}
test('projection gap and wrong event type cannot pass',t=>{
  const db=fixture(t);ack(db,2);assert.equal(audit(db).status,'reconciliation_required');
  ack(db,1);ack(db,2);db.exec("UPDATE core_task_projection SET event_type='start'");assert.equal(audit(db).status,'reconciliation_required');
});
test('cross-owner scope and invalid identifiers fail closed',t=>{
  const db=fixture(t);assert.throws(()=>inspectTaskDeliveryRecovery(db,{...s,userId:'u2'}),/journal_not_found/);
  assert.throws(()=>inspectTaskDeliveryRecovery(db,{...s,userId:'bad id'}),/invalid_scope/);
});
