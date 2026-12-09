import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createAgentRecoveryAudit} from '../evaluation/core-agent-recovery-audit.js';
import {createD1AgentRun} from '../evaluation/core-d1-agent-run.js';

const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},hash='d'.repeat(64);
const step={id:'a',capability:'agent',action:'agent.fixture_write',dependsOn:[]};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);");
 for(const n of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-agent-effect.sql'])
  db.exec(readFileSync(new URL('../evaluation/'+n,import.meta.url),'utf8'));
 db.prepare("INSERT INTO sessions VALUES(?,'u1',4102444800)").run(hash);
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db);journal.create(scope,{steps:[step]});
 journal.append(scope,'wait',{taskId:'t1',expectedRevision:0,type:'wait_for_approval',stepId:'a'});
 journal.append(scope,'seen',{taskId:'t1',expectedRevision:1,type:'approval_observed',stepId:'a',approvalRef:'ap1'});
 const proposal={...scope,stepId:'a',action:step.action,expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(journal.read(scope)),
  targetDigest:'a'.repeat(64),actionDigest:'b'.repeat(64),runId:'run1',admissionRef:'admit1'};
 createAgentApprovalStore(db).recordVerifiedApproval(proposal,'ap1',1000,900000);
 // Minimal D1 stand-in: a batch is one transaction.
 const statement=(sql,args=[])=>({sql,args,bind:(...a)=>statement(sql,a),all:async()=>({results:db.prepare(sql).all(...args)})});
 let beforeWrite=null;
 const d1={prepare:sql=>statement(sql),async batch(list){
  await Promise.resolve();
  if(beforeWrite&&list.some(s=>/^(UPDATE|INSERT)/.test(s.sql))){beforeWrite();beforeWrite=null;}
  db.exec('BEGIN');
  try{const out=list.map(s=>({results:db.prepare(s.sql).all(...s.args)}));db.exec('COMMIT');return out;}
  catch(error){db.exec('ROLLBACK');throw error;}
 }};
 let now=2000;
 const run=()=>createD1AgentRun(d1,{clock:()=>now,leaseMs:60000});
 const auth={session:{id:'u1'},sessionHash:hash};
 const target={workspaceId:'w1',taskId:'t1',eventId:'start1',approvalId:'ap1',proposal};
 const consumed=()=>db.prepare('SELECT consumed_at c FROM core_action_approvals').get().c;
 const untouched=()=>{assert.equal(consumed(),null);assert.equal(journal.read(scope).revision,2);};
 return {db,journal,proposal,run,auth,target,consumed,untouched,setNow:x=>now=x,onWrite:fn=>beforeWrite=fn};
}

test('start consumes the approval once and stays readable by the existing journal',async t=>{
 const f=fixture(t),r=await f.run().start(f.auth,f.target);
 assert.equal(r.status,'start_recorded');assert.equal(r.authorization,'not_granted');
 assert.equal(f.consumed(),2000);assert.equal(f.journal.read(scope).status,'running');
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,3);
 await assert.rejects(f.run().start(f.auth,{...f.target,eventId:'start2'}));
});
test('two competing starts record exactly one',async t=>{
 const f=fixture(t);
 const out=await Promise.allSettled(['x','y'].map(eventId=>f.run().start(f.auth,{...f.target,eventId})));
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.journal.read(scope).revision,3);
});
test('session revoked after the snapshot writes nothing',async t=>{
 const f=fixture(t);f.onWrite(()=>f.db.exec('DELETE FROM sessions'));
 await assert.rejects(f.run().start(f.auth,f.target));f.untouched();
});
test('expired approval, changed action and foreign owner write nothing',async t=>{
 const f=fixture(t);
 await assert.rejects(f.run().start(f.auth,{...f.target,proposal:{...f.proposal,actionDigest:'c'.repeat(64)}}));
 await assert.rejects(f.run().start({session:{id:'u2'},sessionHash:hash},f.target));
 f.setNow(900000);await assert.rejects(f.run().start(f.auth,f.target));f.untouched();
});
test('failed event insert rolls back approval consumption',async t=>{
 const f=fixture(t);
 f.db.exec("CREATE TRIGGER boom BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'boom'); END;");
 await assert.rejects(f.run().start(f.auth,f.target),/boom/);f.untouched();
});
test('after a restart an expired run is held for reconciliation, never retried',async t=>{
 const f=fixture(t);await f.run().start(f.auth,f.target);
 f.setNow(61999);assert.equal((await f.run().recoverInterrupted(scope)).status,'lease_active');
 f.setNow(62000);const r=await f.run().recoverInterrupted(scope);
 assert.equal(r.status,'reconciliation_required');assert.equal(r.retryAllowed,false);
 assert.equal(f.journal.read(scope).status,'reconciliation_required');
 assert.equal((await f.run().recoverInterrupted(scope)).status,'nothing_to_recover');
 const audit=createAgentRecoveryAudit(f.db,{now:()=>62000}).inspect(f.auth.session,
  {proposal:f.proposal,approvalId:'ap1',receiptRef:r.receiptRef,expectedRevision:r.revision});
 assert.equal(audit.status,'observation_required');
});
test('cancel before start blocks it; cancel during a run keeps the outcome unresolved',async t=>{
 const f=fixture(t),cancel={workspaceId:'w1',taskId:'t1',eventId:'c1'};
 await f.run().start(f.auth,f.target);
 await f.run().cancel(f.auth,{...cancel,expectedRevision:3});
 assert.equal(f.journal.read(scope).status,'stopping');
 f.setNow(62000);assert.equal((await f.run().recoverInterrupted(scope)).status,'reconciliation_required');
 const g=fixture(t);await g.run().cancel(g.auth,{...cancel,expectedRevision:2});
 await assert.rejects(g.run().start(g.auth,g.target));assert.equal(g.consumed(),null);
});
