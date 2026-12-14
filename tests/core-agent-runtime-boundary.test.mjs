import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createAgentEffectInspector} from '../evaluation/core-agent-effect.js';
import {handleCoreTaskDetail} from '../src/core/task-journal-route.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},step={id:'a',capability:'agent',action:'agent.fixture_write',dependsOn:[]};
const unavailable={status:'evidence_unavailable',authorization:'not_granted'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const n of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-agent-effect.sql'])db.exec(readFileSync(new URL('../evaluation/'+n,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1);");
 let clock=250;const journal=createTaskJournal(db,{agentApprovalClock:()=>150,agentEffectClock:()=>clock});journal.create(scope,{steps:[step]});
 journal.append(scope,'wait',{taskId:'t1',expectedRevision:0,type:'wait_for_approval',stepId:'a'});
 journal.append(scope,'observed',{taskId:'t1',expectedRevision:1,type:'approval_observed',stepId:'a',approvalRef:'ap1'});
 const proposal={...scope,stepId:'a',action:step.action,expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(journal.read(scope)),targetDigest:'a'.repeat(64),actionDigest:'b'.repeat(64),runId:'run1',admissionRef:'admit1'};
 createAgentApprovalStore(db).recordVerifiedApproval(proposal,'ap1',100,200);
 journal.appendApprovedAgentStart(scope,'start',{taskId:'t1',expectedRevision:2,type:'start',stepId:'a',runId:'run1',admissionRef:'admit1'},{proposal,approvalId:'ap1'});
 const session={id:'u1'},proof=b=>({verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'c'.repeat(64),observedAt:clock});
 const target=()=>({proposal,approvalId:'ap1',receiptRef:'receipt1',expectedRevision:journal.read(scope).revision});
 const invoke=(method,verify=proof)=>createAgentEffectInspector(db,{now:()=>clock,verifyEffect:async b=>verify(b)})[method](session,target());
 const count=()=>db.prepare('SELECT count(*) n FROM core_agent_effect_observations').get().n;
 const finalize=observationDigest=>journal.appendVerifiedAgentFinish(scope,'finish',{taskId:'t1',expectedRevision:journal.read(scope).revision,type:'finish',stepId:'a',runId:'run1',receiptRef:'receipt1',outcome:'succeeded'},{proposal,approvalId:'ap1',observationDigest});
 const detail=async owner=>handleCoreTaskDetail(new Request('https://fixture.invalid/api/core/tasks/detail?workspaceId=w1&taskId=t1'),{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:{prepare(sql){return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}},CHAT_LIMITER:{limit:async()=>({success:true})}},{getSession:async()=>({id:owner})});
 return {db,journal,session,proof,invoke,count,finalize,detail,setClock:x=>clock=x};
}
for(const method of ['inspect','record'])for(const next of ['u2',undefined])test(method+' denies changed principal '+String(next)+' during async verifier',async t=>{
 const f=fixture(t);const result=await f.invoke(method,async b=>{await Promise.resolve();f.session.id=next;return f.proof(b);});
 assert.deepEqual(result,unavailable);assert.equal(f.count(),0);assert.equal(f.journal.read(scope).status,'running');
});
test('stable authenticated inspection is read-only; verified record finalizes exactly once and projects owner-only detail',async t=>{
 const f=fixture(t);assert.equal((await f.invoke('inspect')).status,'effect_observed');assert.equal(f.count(),0);
 const before=await f.detail('u1');assert.equal(before.status,200);assert.equal((await before.json()).task.status,'running');
 const record=await f.invoke('record');assert.equal(record.status,'effect_recorded');assert.equal(record.authorization,'not_granted');assert.equal(f.count(),1);
 assert.equal(f.journal.read(scope).status,'running');assert.equal(f.finalize(record.observationDigest).status,'finish_recorded');assert.equal(f.journal.read(scope).status,'succeeded');
 assert.throws(()=>f.finalize(record.observationDigest));assert.equal(f.count(),1);assert.equal(f.db.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,4);
 const after=await f.detail('u1');assert.equal(after.status,200);const body=await after.json();assert.equal(body.task.status,'succeeded');assert.doesNotMatch(JSON.stringify(body),/receipt1|run1|admit1|ap1/);
 assert.equal((await f.detail('u2')).status,404);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('recorded evidence cannot authorize stale finalization',async t=>{
 const f=fixture(t),r=await f.invoke('record');assert.equal(r.status,'effect_recorded');f.setClock(60251);
 assert.throws(()=>f.finalize(r.observationDigest),/agent_effect_evidence_required/);assert.equal(f.journal.read(scope).status,'running');assert.equal(f.db.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,null);
});
