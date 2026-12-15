import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1} from './e2e/harness.js';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';
import {CONTROL_SQL,SOURCE_ANCHOR} from '../evaluation/hosted-app-free-tier-worker.mjs';
import worker from '../evaluation/hosted-automation-v2-cpu-worker.mjs';
import lean from '../evaluation/hosted-automation-v2-lean-worker.mjs';
import {AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
const run='qa-v2-0123456789abcdef01234567';
function fixture(t){
 const db=createD1();t.after(()=>db.sqlite.close());
 db.sqlite.exec(loadCoreResearchStagingMigration().sql);
 db.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql'])db.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 db.sqlite.exec(CONTROL_SQL);
 db.sqlite.prepare("INSERT INTO hosted_app_qa_control VALUES(1,?,'passed',0,?)").run(SOURCE_ANCHOR,'historical-evidence');
 db.sqlite.exec("CREATE TABLE hosted_automation_v2_cpu_control(id INTEGER PRIMARY KEY CHECK(id=1),run_id TEXT NOT NULL,mode TEXT NOT NULL,expires_at INTEGER NOT NULL,expected_generation INTEGER NOT NULL,receipt TEXT)");
 const now=Math.floor(Date.now()/1000),due=now-5,owner='qa-v2-cpu-owner',scope='qa-v2-cpu-workspace';
 db.sqlite.prepare("INSERT INTO hosted_automation_v2_cpu_control VALUES(1,?,'armed',?,0,NULL)").run(run,now+600);
 db.sqlite.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(owner,'qa-v2-cpu@example.invalid',now,now);
 db.sqlite.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run(scope,owner,'Synthetic QA only',now);
 for(let i=0;i<32;i++){
  const id='fixture-'+String(i).padStart(2,'0'),ref='cpu-consent-'+i;
  db.sqlite.prepare('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,60,?)').run(owner,scope,id,ref,due);
  if(i>=29)db.sqlite.prepare('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,1,?,60,?,?,?)').run(owner,scope,id,ref,now-65,due,now+300);
 }
 const env={DB:Object.freeze({prepare:db.prepare,batch:db.batch}),QA_RUN_ID:run};
 const read=()=>db.sqlite.prepare('SELECT * FROM hosted_automation_v2_cpu_control').get();
 const history=()=>db.sqlite.prepare('SELECT * FROM hosted_app_qa_control').get();
 return {db,env,read,history};
}
test('hosted v2 proof scans 32, admits only three review tasks, preserves historical evidence and never retries',async t=>{
 const f=fixture(t),saved=f.history();let noRetry=0;
 const event={cron:AUTOMATION_REVIEW_CRON,noRetry(){noRetry++}};
 await worker.scheduled(event,f.env);
 const after=f.read(),receipt=JSON.parse(after.receipt);
 assert.equal(after.mode,'passed');assert.equal(after.expires_at,0);assert.equal(receipt.created,3);assert.equal(receipt.scanned,32);assert.equal(receipt.blocked,29);assert.equal(receipt.externalDispatch,false);assert.ok(receipt.calls<=33);assert.ok(receipt.statements<=33);
 assert.deepEqual(f.history(),saved);
 await worker.scheduled(event,f.env);
 assert.deepEqual(f.read(),after);assert.equal(noRetry,2);assert.equal((await worker.fetch()).status,404);
});
test('hosted probe refuses extra bindings, wrong lease, wrong cron and foreign workspace without claiming',async t=>{
 const f=fixture(t),before=f.read(),event={cron:AUTOMATION_REVIEW_CRON,noRetry(){}};
 await worker.scheduled(event,{...f.env,AI:{}});
 await worker.scheduled(event,{...f.env,QA_RUN_ID:'qa-v2-ffffffffffffffffffffffff'});
 await worker.scheduled({cron:'* * * * *',noRetry(){}},f.env);
 await worker.scheduled({cron:AUTOMATION_REVIEW_CRON},f.env);
 const now=Math.floor(Date.now()/1000);
 f.db.sqlite.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run('foreign','foreign@example.invalid',now,now);
 f.db.sqlite.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run('foreign-workspace','foreign','Foreign',now);
 await worker.scheduled(event,f.env);
 assert.deepEqual(f.read(),before);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM core_tasks').get().n,0);
});

function leanFixture(t){
 const f=fixture(t);
 f.db.sqlite.exec('CREATE TABLE hosted_automation_v2_lean_control AS SELECT * FROM hosted_automation_v2_cpu_control');
 return {...f,leanRead:()=>f.db.sqlite.prepare('SELECT * FROM hosted_automation_v2_lean_control').get()};
}
test('lean CPU probe preserves full workload and terminal receipt, with native D1 binding',async t=>{
 const f=leanFixture(t),old=f.read(),historical=f.history();let noRetry=0;
 const event={cron:AUTOMATION_REVIEW_CRON,noRetry(){noRetry++}};
 await lean.scheduled(event,f.env);
 const after=f.leanRead();
 assert.equal(after.mode,'passed');assert.equal(after.expires_at,0);
 assert.deepEqual(JSON.parse(after.receipt),{run,scanned:32,created:3,blocked:29,externalDispatch:false,probe:'lean'});
 assert.deepEqual(f.read(),old);assert.deepEqual(f.history(),historical);
 assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM core_task_journals WHERE revision=0').get().n,3);
 assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 await lean.scheduled(event,f.env);assert.deepEqual(f.leanRead(),after);assert.equal(noRetry,2);
 assert.equal((await lean.fetch()).status,404);
});
test('lean atomic claim rejects extra bindings, stale expiry, wrong run, foreign scope and wrong checkpoint',async t=>{
 const f=leanFixture(t),event={cron:AUTOMATION_REVIEW_CRON,noRetry(){}};
 await lean.scheduled(event,{...f.env,AI:{}});await lean.scheduled(event,{...f.env,QA_RUN_ID:'qa-v2-ffffffffffffffffffffffff'});
 await lean.scheduled({cron:'* * * * *',noRetry(){}},f.env);
 await lean.scheduled({cron:AUTOMATION_REVIEW_CRON},f.env);
 const expiry=f.leanRead().expires_at;
 f.db.sqlite.exec('UPDATE hosted_automation_v2_lean_control SET expires_at=0');
 await lean.scheduled(event,f.env);assert.equal(f.leanRead().mode,'armed');
 f.db.sqlite.prepare('UPDATE hosted_automation_v2_lean_control SET expires_at=?,expected_generation=1').run(expiry);
 await lean.scheduled(event,f.env);assert.equal(f.leanRead().mode,'armed');
 f.db.sqlite.exec('UPDATE hosted_automation_v2_lean_control SET expected_generation=0');
 const now=Math.floor(Date.now()/1000);
 f.db.sqlite.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run('foreign','foreign@example.invalid',now,now);
 f.db.sqlite.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run('foreign-workspace','foreign','Foreign',now);
 const before=f.leanRead();
 await lean.scheduled(event,f.env);assert.deepEqual(f.leanRead(),before);
 assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM core_tasks').get().n,0);
});
