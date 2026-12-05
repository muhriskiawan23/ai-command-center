import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createLocalResearchInspection} from '../evaluation/core-local-research-inspection.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'s1'};
const target={workspaceId:'w1',taskId:'s1',stepId:'inspect',requestId:'req',expectedRevision:0};
const session={id:'u1'};
function fixture(t,{action='studio.inspect_research',capability='studio',dependency=false,dbPath=':memory:'}={}){
 const db=new DatabaseSync(dbPath);t.after(()=>{if(db.isOpen)db.close();});db.exec('PRAGMA foreign_keys=ON');
 for(const path of ['migrations/0001_auth_and_chat.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-artifact-handoff.sql','evaluation/core-research-evidence.sql','evaluation/core-chat-research.sql'])db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 db.exec("INSERT INTO users(id,email,created_at,updated_at) VALUES('u1','u1@example.invalid',1,1),('u2','u2@example.invalid',1,1); INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES('c1','u1',1,1); INSERT INTO messages(id,conversation_id,user_id,role,content,created_at) VALUES(1,'c1','u1','assistant','synthetic answer',1); INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('r1','u1','w1','rreq',1),('s1','u1','w1','sreq',1);");
 const journal=createTaskJournal(db),producer={...scope,taskId:'r1'};
 journal.create(producer,{steps:[{id:'record',capability:'research',action:'research.record_evidence',dependsOn:[]}]});
 journal.append(producer,'start',{type:'start',taskId:'r1',expectedRevision:0,stepId:'record',runId:'research-run',admissionRef:'research-admit'});
 journal.append(producer,'finish',{type:'finish',taskId:'r1',expectedRevision:1,stepId:'record',runId:'research-run',receiptRef:'research-receipt',outcome:'succeeded'});
 journal.create(scope,{steps:[...(dependency?[{id:'prior',capability:'agent',action:'agent.plan',dependsOn:[]}]:[]),{id:'inspect',capability,action,dependsOn:dependency?['prior']:[]}]});
 const evidence=JSON.stringify({version:1,provider:'tavily',status:'sources_available',sources:[{sourceId:1,coverage:'citation_only',truncated:false}],excludedCount:0});
 const digest=createHash('sha256').update(evidence).digest('hex');
 db.exec("INSERT INTO core_artifacts VALUES('a1','u1','w1','r1','research',1)");
 db.prepare("INSERT INTO core_artifact_versions VALUES('u1','w1','a1',1,'r1',2,?)").run(digest);
 db.prepare("INSERT INTO core_research_evidence VALUES('u1','w1','a1',1,?)").run(evidence);
 db.prepare("INSERT INTO core_chat_research VALUES(1,'u1','c1','w1','r1','s1','a1',?)").run(digest);
 let enabled=true,permissions=['studio.inspect_research'],now=100;
 const runner=createLocalResearchInspection(db,{clock:()=>now,readPolicy:(s,a)=>{assert.deepEqual(s,scope);assert.equal(a,'studio.inspect_research');return {enabled,allowedPermissions:permissions,deadlineAt:200};}});
 return {db,journal,runner,execute:(s=session,x=target)=>runner.execute(s,x),setPolicy:(e,p)=>{enabled=e;permissions=p;},setNow:n=>{now=n;},status:()=>journal.read(scope)};
}
test('fixed local inspection executes existing artifact reader and persists verified completion once',async t=>{
 const f=fixture(t);const r=await f.execute();assert.deepEqual(r,{taskId:'s1',stepId:'inspect',revision:2,status:'succeeded',outcome:'succeeded'});
 assert.equal(f.status().status,'succeeded');assert.equal(f.db.prepare("SELECT count(*) AS n FROM core_task_outbox WHERE task_id='s1'").get().n,2);
 await assert.rejects(f.execute(),/stale_revision/);assert.equal(f.status().revision,2);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('invalid identity, wrong owner/workspace, stale revision and revoked grant fail before a start',async t=>{
 const f=fixture(t);await assert.rejects(f.execute(null),/authentication_required/);await assert.rejects(f.execute({id:'u2'}),/journal_not_found/);await assert.rejects(f.execute(session,{...target,workspaceId:'w2'}),/journal_not_found/);await assert.rejects(f.execute(session,{...target,expectedRevision:1}),/stale_revision/);
 f.setPolicy(true,[]);await assert.rejects(f.execute(),/inspection_permission_required/);f.setPolicy(false,['studio.inspect_research']);await assert.rejects(f.execute(),/inspection_disabled/);assert.equal(f.status().revision,0);
});
test('wrong action and unresolved dependencies cannot execute this local path',async t=>{
 for(const config of [{action:'forge.merge',capability:'forge'},{action:'studio.other'},{dependency:true}]){const f=fixture(t,config);await assert.rejects(f.execute(),/inspection_(action_unavailable|not_ready)/);assert.equal(f.status().revision,0);}
});
test('corrupt evidence fails instead of recording success; missing reference does not start',async t=>{
 const f=fixture(t);f.db.exec("UPDATE core_research_evidence SET evidence_json='{}'");assert.equal((await f.execute()).outcome,'failed');assert.equal(f.status().status,'failed');
 const missing=fixture(t);missing.db.exec("UPDATE core_chat_research SET artifact_id='missing',digest='invalid'");await assert.rejects(missing.execute(),/inspection_reference_invalid/);assert.equal(missing.status().revision,0);
});
test('cancellation during evidence verification finishes the recorded run as cancelled',async t=>{
 const f=fixture(t);const promise=f.execute();assert.equal(f.status().status,'running');f.journal.append(scope,'cancel',{taskId:'s1',expectedRevision:1,type:'cancel_requested'});const result=await promise;assert.equal(result.outcome,'cancelled');assert.equal(result.status,'cancelled');assert.equal(result.revision,3);
});
test('grant revocation or expired context during verification cannot publish success',async t=>{
 const f=fixture(t);const p=f.execute();f.setPolicy(false,[]);assert.equal((await p).outcome,'failed');const other=fixture(t);const q=other.execute();other.setNow(200);assert.notEqual((await q).outcome,'succeeded');
});
test('concurrent requests cannot start the same revision twice',async t=>{
 const f=fixture(t);const p=f.execute();assert.equal(f.status().revision,1);await assert.rejects(f.execute(),/stale_revision/);assert.equal((await p).outcome,'succeeded');assert.equal(f.status().revision,2);
});

function reopenFixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-inspection-'));const dbPath=join(dir,'journal.sqlite');
 const f=fixture(t,{dbPath});let reopened;
 t.after(()=>{if(reopened?.isOpen)reopened.close();if(f.db.isOpen)f.db.close();rmSync(dir,{recursive:true,force:true});});
 return {...f,reopen(){f.db.close();reopened=new DatabaseSync(dbPath);reopened.exec('PRAGMA foreign_keys=ON');
  const journal=createTaskJournal(reopened);const runner=createLocalResearchInspection(reopened,{clock:()=>100,readPolicy:()=>({enabled:true,allowedPermissions:['studio.inspect_research'],deadlineAt:200})});
  return {journal,runner,db:reopened};
 }};
}
test('persisted unfinished start remains running after reopen; no automatic replay',async t=>{
 const f=reopenFixture(t);
 // Simulate interruption after a committed start, before any finish is recorded.
 f.journal.append(scope,'interrupted-start',{taskId:'s1',expectedRevision:0,type:'start',stepId:'inspect',runId:'interrupted-run',admissionRef:'interrupted-admission'});
 const r=f.reopen();assert.equal(r.journal.read(scope).status,'running');
 await assert.rejects(r.runner.execute(session,target),/stale_revision/);
 await assert.rejects(r.runner.execute(session,{...target,expectedRevision:1}),/inspection_not_ready/);
 assert.equal(r.journal.read(scope).revision,1);
 assert.equal(r.db.prepare("SELECT count(*) AS n FROM core_task_outbox WHERE task_id='s1'").get().n,1);
});
test('persisted successful finish remains terminal after reopen',async t=>{
 const f=reopenFixture(t);assert.equal((await f.execute()).outcome,'succeeded');
 const r=f.reopen();assert.equal(r.journal.read(scope).status,'succeeded');
 await assert.rejects(r.runner.execute(session,{...target,expectedRevision:2}),/inspection_not_ready/);
 assert.equal(r.journal.read(scope).revision,2);
 assert.equal(r.db.prepare("SELECT count(*) AS n FROM core_task_outbox WHERE task_id='s1'").get().n,2);
 assert.deepEqual(r.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('persisted uncertain outcome requires reconciliation after reopen',async t=>{
 const f=reopenFixture(t);
 f.journal.append(scope,'start-uncertain',{taskId:'s1',expectedRevision:0,type:'start',stepId:'inspect',runId:'uncertain-run',admissionRef:'uncertain-admission'});
 f.journal.append(scope,'finish-uncertain',{taskId:'s1',expectedRevision:1,type:'finish',stepId:'inspect',runId:'uncertain-run',receiptRef:'uncertain-receipt',outcome:'uncertain'});
 const r=f.reopen();assert.equal(r.journal.read(scope).status,'reconciliation_required');
 await assert.rejects(r.runner.execute(session,{...target,expectedRevision:2}),/inspection_not_ready/);
 assert.equal(r.journal.read(scope).revision,2);
});

test('valid evidence bytes cannot bypass inconsistent producer journal replay',async t=>{
 const f=fixture(t);
 // The existing SQL proof still sees the matching start/finish and revision >= 2.
 // A nonexistent third event must invalidate the producer's full journal.
 f.db.exec("UPDATE core_task_journals SET revision=3 WHERE task_id='r1'");
 const result=await f.execute();
 assert.equal(result.outcome,'failed');assert.equal(f.status().status,'failed');
 assert.equal(f.status().revision,2);
});
test('producer journal becoming inconsistent during asynchronous evidence read prevents success',async t=>{
 const f=fixture(t);const pending=f.execute();
 assert.equal(f.status().status,'running');
 f.db.exec("UPDATE core_task_journals SET revision=3 WHERE task_id='r1'");
 const result=await pending;
 assert.equal(result.outcome,'failed');assert.equal(f.status().revision,2);
 assert.equal(f.db.prepare("SELECT count(*) AS n FROM core_task_outbox WHERE task_id='s1'").get().n,2);
});
