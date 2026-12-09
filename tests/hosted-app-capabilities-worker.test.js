import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker,{CANDIDATE,CONTROL_SQL,runPrivateTick} from '../evaluation/hosted-app-capabilities-worker.mjs';
import {createD1,seedSession} from './e2e/harness.js';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';
const cron={cron:'* * * * *'};
function fixture(t,{mode='armed',candidate=CANDIDATE,expires=Date.now()+5*60000}={}){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 DB.sqlite.exec(loadCoreResearchStagingMigration().sql);
 DB.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql'])DB.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 DB.sqlite.exec(CONTROL_SQL);
 DB.sqlite.prepare('INSERT INTO hosted_app_qa_control VALUES(1,?,?,?,NULL)').run(candidate,mode,expires);
 const row=()=>DB.sqlite.prepare('SELECT mode,expires_at,evidence_json FROM hosted_app_qa_control').get();
 return {DB,row};
}
test('private actual-app capability runner completes one synthetic scenario and cannot replay',async t=>{
 const {DB,row}=fixture(t);
 await runPrivateTick(cron,{DB});
 const r=row(),e=JSON.parse(r.evidence_json);assert.equal(r.mode,'passed',JSON.stringify(e));assert.equal(r.expires_at,0);
 assert.equal(e.candidate,CANDIDATE);assert.equal(e.cases.length,28);assert.equal(e.providerInvocation,false);
 assert.equal(e.syntheticProviders,true);assert.equal(e.searchCalls,1);assert.equal(e.automationTickExecuted,true);
 assert.equal(e.sessionCleanupVerified,true);assert.equal(e.activeScheduleCleanupVerified,true);
 assert.equal(e.automationTickScope,'synthetic-due-consent-owner-review');
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM core_automation_occurrences').get().n,1);
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM core_automation_schedules WHERE revoked=0').get().n,0);
 assert.ok(e.cases.includes('actual_tick_owner_review'));
 assert.deepEqual(e.capabilities,['Chat','Memory','Research','Studio','Automations','Agent']);assert.deepEqual(e.unproven,['BOR Forge','Durable Agent runtime']);
 assert.equal(e.agentScope,'multi-agent-chat-not-durable-agent-runtime');
 assert.ok(e.cases.includes('actual_agent_distinct_completed_steps'));
 assert.ok(e.cases.includes('actual_agent_workspace_context_no_search'));
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);
 assert.deepEqual(DB.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 await runPrivateTick(cron,{DB});assert.deepEqual(row(),r);
 assert.equal((await worker.fetch(new Request('https://fixture.invalid/anything'),{DB})).status,404);
});
test('private QA runner refuses wrong gate, expired gate, unexpected binding or cron',async t=>{
 for(const variant of [{mode:'off'},{candidate:'wrong'},{expires:Date.now()-1},{expires:Date.now()+16*60000},{extra:true},{wrongCron:true}]){
  const {DB,row}=fixture(t,variant),before=row();
  await runPrivateTick(variant.wrongCron?{cron:'0 * * * *'}:cron,variant.extra?{DB,AI:{run(){throw Error('must not invoke')}}}:{DB});
  assert.deepEqual(row(),before);assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM users').get().n,0);
 }
});
test('private QA runner records failure and preserves preexisting identities without rearming',async t=>{
 const {DB,row}=fixture(t);seedSession(DB,{id:'existing-user',email:'existing@example.invalid',sessionBytes:32});
 const before=DB.sqlite.prepare('SELECT COUNT(*) n FROM users').get().n;
 await runPrivateTick(cron,{DB});
 const r=row();assert.equal(r.mode,'failed');assert.equal(r.expires_at,0);assert.equal(JSON.parse(r.evidence_json).reason,'nonempty_fixture_users');
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM users').get().n,before);
 await runPrivateTick(cron,{DB});assert.deepEqual(row(),r);
});

test('private QA rejects pre-existing usage even when user and workspace tables are empty',async t=>{
 const {DB,row}=fixture(t);
 DB.sqlite.prepare('INSERT INTO daily_usage(day,subject,units,updated_at) VALUES(?,?,?,?)').run('2026-12-09','synthetic-prior',1,1);
 await runPrivateTick(cron,{DB});
 const r=row();assert.equal(r.mode,'failed');assert.equal(r.expires_at,0);
 assert.equal(JSON.parse(r.evidence_json).reason,'nonempty_fixture_daily_usage');
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM users').get().n,0);
 assert.equal(DB.sqlite.prepare('SELECT units FROM daily_usage').get().units,1);
});

// Deliberate transport faults must never be reported as a successful hosted run.
for(const fault of ['unconfirmed_write','residual_session','residual_schedule'])test('private QA refuses '+fault+' cleanup evidence',async t=>{
 const {DB,row}=fixture(t),batch=DB.batch.bind(DB);let cleanupCalls=0;
 DB.batch=async statements=>{
  const result=await batch(statements);
  if(statements.length===4&&result[2]?.results?.length===1&&Object.hasOwn(result[2].results[0],'n')&&result[3]?.results?.length===1&&Object.hasOwn(result[3].results[0],'n')){
   cleanupCalls++;
   if(fault==='unconfirmed_write')result[0].meta.changes=0;
   if(fault==='residual_session')result[2].results[0].n=1;
   if(fault==='residual_schedule')result[3].results[0].n=1;
  }
  return result;
 };
 await runPrivateTick(cron,{DB});
 const r=row(),e=JSON.parse(r.evidence_json);assert.equal(cleanupCalls,1);assert.equal(r.mode,'failed');assert.equal(r.expires_at,0);
 assert.equal(e.reason,({unconfirmed_write:'session_cleanup_unconfirmed',residual_session:'session_cleanup_residual',residual_schedule:'schedule_cleanup_residual'})[fault]);
 assert.equal(e.sessionCleanupVerified,undefined);assert.equal(e.activeScheduleCleanupVerified,undefined);
 await runPrivateTick(cron,{DB});assert.deepEqual(row(),r);
});
test('concurrent private ticks claim exactly one synthetic scenario',async t=>{
 const {DB,row}=fixture(t);
 await Promise.all([runPrivateTick(cron,{DB}),runPrivateTick(cron,{DB}),runPrivateTick(cron,{DB})]);
 const r=row(),e=JSON.parse(r.evidence_json);assert.equal(r.mode,'passed',JSON.stringify(e));assert.equal(e.cases.length,28);
 assert.equal(e.sessionCleanupVerified,true);assert.equal(e.activeScheduleCleanupVerified,true);
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM users').get().n,2);
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM core_automation_occurrences').get().n,1);
 assert.equal(DB.sqlite.prepare('SELECT COUNT(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);
});
