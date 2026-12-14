import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createApprovalStore} from '../evaluation/core-approval.js';
import {createTaskOutbox} from '../evaluation/core-task-outbox.js';
const s={userId:'u1',workspaceId:'w1',taskId:'t1'};
const proposal={...s,stepId:'merge',action:'forge.commit',targetDigest:'a'.repeat(64),actionDigest:'b'.repeat(64)};
const start={taskId:'t1',expectedRevision:2,type:'start',stepId:'merge',runId:'run1',admissionRef:'admit1'};
const approval={proposal,approvalId:'ap1',now:150};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u1');");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES ('w1','u1','One',1); INSERT INTO core_tasks VALUES ('t1','u1','w1','r1',1);");
 const j=createTaskJournal(db),a=createApprovalStore(db);j.create(s,{steps:[{id:'merge',capability:'forge',action:'forge.commit',dependsOn:[]}]});
 j.append(s,'wait',{taskId:'t1',expectedRevision:0,type:'wait_for_approval',stepId:'merge'});
 a.recordVerifiedApproval(proposal,'ap1',100,200);
 j.append(s,'observe',{taskId:'t1',expectedRevision:1,type:'approval_observed',stepId:'merge',approvalRef:'ap1'});
 return {db,j,a,outbox:createTaskOutbox(db)};
}
const consumed=db=>db.prepare('SELECT consumed_at FROM core_action_approvals').get().consumed_at;
test('exact approval consumption and recorded start commit together with event and outbox',t=>{
 const {db,j,outbox}=fixture(t);const state=j.appendApprovedStart(s,'start',start,approval);
 assert.equal(state.status,'running');assert.equal(state.revision,3);assert.equal(consumed(db),150);
 assert.deepEqual(outbox.pending(s).map(e=>e.revision),[1,2,3]);
 assert.throws(()=>j.appendApprovedStart(s,'start',start,approval),/approved_start_already_recorded/);
 assert.throws(()=>j.append(s,'start',start),/approved_start_already_recorded/);
});
test('generic Forge start cannot bypass single-use approval',t=>{
 const {db,j}=fixture(t);assert.throws(()=>j.append(s,'start',start),/forge_approval_required/);
 assert.equal(j.read(s).revision,2);assert.equal(consumed(db),null);
});
test('wrong proposal action, digest, scope, approval id or expiry fails closed',t=>{
 const {db,j}=fixture(t);
 for(const a of [{...approval,proposal:{...proposal,action:'forge.deploy'}},{...approval,proposal:{...proposal,actionDigest:'c'.repeat(64)}},{...approval,proposal:{...proposal,workspaceId:'w2'}},{...approval,approvalId:'other'},{...approval,now:200}])assert.throws(()=>j.appendApprovedStart(s,'start',start,a),/approval_binding_mismatch|approval_not_consumable/);
 assert.equal(j.read(s).revision,2);assert.equal(consumed(db),null);
});
test('outbox failure rolls back approval consumption and recorded start',t=>{
 const {db,j,outbox}=fixture(t);db.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON core_task_outbox WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END;");
 assert.throws(()=>j.appendApprovedStart(s,'start',start,approval),/synthetic_failure/);
 assert.equal(j.read(s).revision,2);assert.equal(consumed(db),null);assert.deepEqual(outbox.pending(s).map(e=>e.revision),[1,2]);
 db.exec('DROP TRIGGER fail_outbox');assert.equal(j.appendApprovedStart(s,'start',start,approval).revision,3);
});
test('stale revision and cancelled task do not consume approval',t=>{
 const {db,j}=fixture(t);assert.throws(()=>j.appendApprovedStart(s,'start',{...start,expectedRevision:1},approval),/stale_revision/);
 j.append(s,'cancel',{taskId:'t1',expectedRevision:2,type:'cancel_requested'});
 assert.throws(()=>j.appendApprovedStart(s,'start',{...start,expectedRevision:3},approval),/task_terminal/);
 assert.equal(consumed(db),null);
});
