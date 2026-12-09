import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createAgentEffectInspector} from '../evaluation/core-agent-effect.js';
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
 const run=(leaseMs=60000)=>createD1AgentRun(d1,{clock:()=>now,leaseMs});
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

// Only the trusted inspector produces persisted observations. Tests do not
// manufacture a successful outcome from a request's claimed receipt.
async function running(t){
 const f=fixture(t);
 await f.run().start(f.auth,f.target);
 return f;
}
async function observe(f,at=3000,verifyEffect){
 f.setNow(at);
 const inspector=createAgentEffectInspector(f.db,{now:()=>at,verifyEffect:verifyEffect??(async binding=>({
  verified:true,bindingDigest:binding.bindingDigest,receiptRef:binding.receiptRef,effectDigest:'e'.repeat(64),observedAt:at
 }))});
 const target={...f.target,eventId:'finish1',receiptRef:'effect1',expectedRevision:f.journal.read(scope).revision};
 const result=await inspector.record(f.auth.session,target);
 return {result,target:{...target,observationDigest:result.observationDigest}};
}
function noFinish(f,revision=3){
 assert.equal(f.journal.read(scope).revision,revision);
 assert.equal(f.db.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get()?.finalized_revision??null,null);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,revision);
}
test('verified D1 finish binds stored proof, journal and outbox in one transaction',async t=>{
 const f=await running(t),{result,target}=await observe(f);
 assert.equal(result.status,'effect_recorded');
 const r=await f.run().finishVerified(f.auth,target);
 assert.deepEqual(r,{status:'finish_recorded',taskId:'t1',revision:4,authorization:'not_granted',retryAllowed:false});
 const state=f.journal.read(scope);
 assert.equal(state.status,'succeeded');assert.equal(state.steps[0].receiptRef,'effect1');
 assert.equal(f.db.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,4);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,4);
 await assert.rejects(f.run().finishVerified(f.auth,target),/stale_revision/);
});
test('D1 finish rejects missing or unverified evidence, forged digest and changed proposal',async t=>{
 const f=await running(t);
 const missing={...f.target,eventId:'finish1',receiptRef:'effect1',expectedRevision:3,observationDigest:'e'.repeat(64)};
 await assert.rejects(f.run().finishVerified(f.auth,missing),/agent_effect_evidence_required/);
 const unverified=await observe(f,3000,async()=>({verified:false}));
 assert.equal(unverified.result.status,'evidence_unavailable');
 await assert.rejects(f.run().finishVerified(f.auth,missing),/agent_effect_evidence_required/);
 const {target}=await observe(f);
 await assert.rejects(f.run().finishVerified(f.auth,{...target,observationDigest:'f'.repeat(64)}),/agent_effect_evidence_required/);
 await assert.rejects(f.run().finishVerified(f.auth,{...target,proposal:{...f.proposal,actionDigest:'c'.repeat(64)}}),/agent_effect_evidence_required/);
 await assert.rejects(f.run().finishVerified(f.auth,{...target,receiptRef:'other'}),/agent_effect_evidence_required/);
 await assert.rejects(f.run().finishVerified({session:{id:'u2'},sessionHash:hash},target),/invalid_agent_effect_target/);
 noFinish(f);
});
test('D1 finish rejects stale or future evidence and expired run leases',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.setNow(2999);await assert.rejects(f.run().finishVerified(f.auth,target),/agent_effect_evidence_required/);
 f.setNow(62000);await assert.rejects(f.run().finishVerified(f.auth,target),/agent_effect_evidence_required/);
 f.setNow(63001);await assert.rejects(f.run(120000).finishVerified(f.auth,target),/agent_effect_evidence_required/);
 noFinish(f);
});
test('D1 finish never upgrades stopping or uncertain steps to success',async t=>{
 const f=await running(t),{target}=await observe(f);
 await f.run().cancel(f.auth,{...f.target,eventId:'cancel1',expectedRevision:3});
 await assert.rejects(f.run().finishVerified(f.auth,{...target,expectedRevision:4}),/agent_effect_binding_mismatch/);
 f.setNow(62000);await f.run().recoverInterrupted(scope);
 await assert.rejects(f.run().finishVerified(f.auth,{...target,expectedRevision:5}),/agent_effect_binding_mismatch/);
 assert.equal(f.journal.read(scope).status,'reconciliation_required');noFinish(f,5);
});
test('competing D1 finishes consume one observation and write exactly one event',async t=>{
 const f=await running(t),{target}=await observe(f);
 const results=await Promise.allSettled(['finish1','finish2'].map(eventId=>f.run().finishVerified(f.auth,{...target,eventId})));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(f.journal.read(scope).revision,4);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_events').get().n,4);
 assert.equal(f.db.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,4);
});
test('D1 finish fails closed when the session is revoked after evidence snapshot',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.onWrite(()=>f.db.exec('DELETE FROM sessions'));
 await assert.rejects(f.run().finishVerified(f.auth,target));noFinish(f);
});
test('D1 finish rejects evidence or event history rewritten after snapshot',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.onWrite(()=>f.db.prepare('UPDATE core_agent_effect_observations SET effect_digest=?').run('f'.repeat(64)));
 await assert.rejects(f.run().finishVerified(f.auth,target));noFinish(f);
 const g=await running(t),{target:other}=await observe(g);
 g.onWrite(()=>g.db.exec("UPDATE core_task_events SET event_id='rewritten' WHERE revision=1"));
 await assert.rejects(g.run().finishVerified(g.auth,other));noFinish(g);
});
test('D1 finish rolls back the entire batch when finalization update fails',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.db.exec("CREATE TRIGGER fail_effect BEFORE UPDATE OF finalized_revision ON core_agent_effect_observations BEGIN SELECT RAISE(ABORT,'finish failed'); END;");
 await assert.rejects(f.run().finishVerified(f.auth,target),/finish failed/);
 noFinish(f);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,3);
});
test('D1 finish rolls back if the outbox trigger does not publish the new revision',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.db.exec('DROP TRIGGER core_task_event_outbox');
 await assert.rejects(f.run().finishVerified(f.auth,target));noFinish(f);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,3);
});
test('D1 finish does not bypass the reserved budget adapter',async t=>{
 const f=await running(t),{target}=await observe(f);
 f.db.exec('CREATE TABLE core_task_budget_reservations(dummy INTEGER)');
 await assert.rejects(f.run().finishVerified(f.auth,target));noFinish(f);
});
test('D1 finish cannot reuse an existing journal event id',async t=>{
 const f=await running(t),{target}=await observe(f);
 await assert.rejects(f.run().finishVerified(f.auth,{...target,eventId:'start1'}));
 noFinish(f);
});
