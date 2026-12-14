import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1} from './e2e/harness.js';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';
import worker,{CONTROL_SQL,SOURCE_ANCHOR,runAgentPrivateTick} from '../evaluation/hosted-app-agent-private-worker.mjs';
const cron={cron:'* * * * *'};
function fixture(t,{candidate=SOURCE_ANCHOR,mode='armed',expiry=Date.now()+300000,agentSchema=true}={}){
 const db=createD1();t.after(()=>db.sqlite.close());
 db.sqlite.exec(loadCoreResearchStagingMigration().sql);db.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql',...(agentSchema?['evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql']:[])])db.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 db.sqlite.exec(CONTROL_SQL);db.sqlite.prepare('INSERT INTO hosted_app_qa_control VALUES(1,?,?,?,NULL)').run(candidate,mode,expiry);
 return {db,binding:Object.freeze({prepare:db.prepare,batch:db.batch}),row:()=>db.sqlite.prepare('SELECT * FROM hosted_app_qa_control').get()};
}
test('private Agent runner claims once, executes six app paths and durable fixture, confirms cleanup',async t=>{
 const f=fixture(t);await Promise.all([runAgentPrivateTick(cron,{DB:f.binding}),runAgentPrivateTick(cron,{DB:f.binding})]);
 const row=f.row(),e=JSON.parse(row.evidence_json);assert.equal(row.mode,'passed',JSON.stringify(e));assert.equal(row.expires_at,0);assert.equal(e.cases.length,29);assert.equal(e.agentCases.length,12);assert.deepEqual(e.unproven,['BOR Forge','External Agent dispatch']);assert.equal(e.providerInvocation,false);assert.equal(e.externalAgentDispatch,false);assert.equal(e.sessionCleanupVerified,true);assert.equal(e.activeScheduleCleanupVerified,true);
 assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM core_automation_schedules WHERE revoked=0').get().n,0);assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 await runAgentPrivateTick(cron,{DB:f.binding});assert.deepEqual(f.row(),row);assert.equal((await worker.fetch()).status,404);
});
test('gate denies off, wrong SHA, expiration, extra binding and wrong cron',async t=>{
 for(const v of [{mode:'off'},{candidate:'wrong'},{expiry:Date.now()-1},{expiry:Date.now()+16*60000},{extra:true},{wrongCron:true}]){const f=fixture(t,v),row=f.row();await runAgentPrivateTick(v.wrongCron?{cron:'0 * * * *'}:cron,v.extra?{DB:f.binding,AI:{}}:{DB:f.binding});assert.deepEqual(f.row(),row);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM users').get().n,0);}
});
test('missing Agent schema fails closed before fixture users are inserted',async t=>{
 const f=fixture(t,{agentSchema:false});await runAgentPrivateTick(cron,{DB:f.binding});const row=f.row();assert.equal(row.mode,'failed');assert.equal(row.expires_at,0);assert.equal(JSON.parse(row.evidence_json).reason,'qa_schema_preflight_failed');assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM users').get().n,0);await runAgentPrivateTick(cron,{DB:f.binding});assert.deepEqual(f.row(),row);
});
test('missing outbox trigger fails closed before fixture users are inserted',async t=>{
 const f=fixture(t);f.db.sqlite.exec('DROP TRIGGER core_task_event_outbox');await runAgentPrivateTick(cron,{DB:f.binding});assert.equal(f.row().mode,'failed');assert.equal(JSON.parse(f.row().evidence_json).reason,'qa_schema_preflight_failed');assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM users').get().n,0);
});
