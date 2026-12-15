import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1} from './e2e/harness.js';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';
import worker,{CONTROL_SQL,STAGE_SQL,SOURCE_ANCHOR,STAGES,runFreeTierTick} from '../evaluation/hosted-app-free-tier-worker.mjs';
const cron={cron:'* * * * *'};
function fixture(t){
 const db=createD1();t.after(()=>db.sqlite.close());db.sqlite.exec(loadCoreResearchStagingMigration().sql);db.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql','staging/core-studio-cleanup-queue.sql'])db.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 db.sqlite.exec(CONTROL_SQL);db.sqlite.exec(STAGE_SQL);db.sqlite.prepare('INSERT INTO hosted_app_qa_control VALUES(1,?,?,?,NULL)').run(SOURCE_ANCHOR,'armed',Date.now()+15*60000-1000);db.sqlite.prepare("INSERT INTO hosted_app_qa_stage_progress VALUES(1,?,0,NULL,'[]')").run(SOURCE_ANCHOR);
 const binding=Object.freeze({prepare:db.prepare,batch:db.batch});return {db,binding,row:()=>db.sqlite.prepare('SELECT * FROM hosted_app_qa_control').get(),progress:()=>db.sqlite.prepare('SELECT * FROM hosted_app_qa_stage_progress').get()};
}
test('bounded stages preserve synthetic workspace across ticks; each is within free D1 invocation limit',async t=>{
 const f=fixture(t),calls=[];for(let i=0;i<STAGES.length;i++){const r=await runFreeTierTick(cron,{DB:f.binding});assert.equal(r?.stage,STAGES[i]);assert.equal(r.passed,true,JSON.stringify(r));if(r.stage==='automation_tick'){assert.ok(r.cases.includes('compact_v2_disabled_profiles_no_work'));assert.ok(r.cases.includes('actual_tick_no_external_dispatch'));}assert.ok(r.d1Calls<=50);calls.push(r.d1Calls);assert.equal(f.progress().stage,i+1);assert.equal(f.row().mode,i===STAGES.length-1?'passed':'armed');assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM core_automation_schedules WHERE revoked=0').get().n,0);}
 t.diagnostic('D1 calls by stage: '+JSON.stringify(calls));const row=f.row();await runFreeTierTick(cron,{DB:f.binding});assert.deepEqual(f.row(),row);assert.equal((await worker.fetch()).status,404);assert.equal(row.expires_at,0);assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('wrong source, extra binding, expired lease and already claimed stage never execute',async t=>{
 const f=fixture(t),row=f.row();await runFreeTierTick(cron,{DB:f.binding,AI:{}});await runFreeTierTick({cron:'0 * * * *'},{DB:f.binding});assert.deepEqual(f.row(),row);
 for(const [sql,values] of [["UPDATE hosted_app_qa_control SET candidate=?",['wrong']],["UPDATE hosted_app_qa_control SET candidate=?,expires_at=?",[SOURCE_ANCHOR,Date.now()-1]],["UPDATE hosted_app_qa_control SET mode='running',expires_at=?",[Date.now()+60000]]]){f.db.sqlite.prepare(sql).run(...values);const before=f.row();assert.equal(await runFreeTierTick(cron,{DB:f.binding}),undefined);assert.deepEqual(f.row(),before);assert.equal(f.progress().stage,0);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM users').get().n,0);}
});
test('a competing cron cannot run a stage twice',async t=>{const f=fixture(t);const out=await Promise.all([runFreeTierTick(cron,{DB:f.binding}),runFreeTierTick(cron,{DB:f.binding})]);assert.equal(out.filter(Boolean).length,1);assert.equal(out.find(Boolean).passed,true);assert.equal(f.progress().stage,1);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM users').get().n,2);});
test('preflight on a populated database stops without touching its records',async t=>{
 const f=fixture(t);f.db.sqlite.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run('foreign-user','foreign@example.invalid',1,1);
 const before=f.db.sqlite.prepare('SELECT * FROM users').all();const r=await runFreeTierTick(cron,{DB:f.binding});assert.equal(r.passed,false);assert.equal(r.reason,'qa_fixture_preflight');assert.equal(f.row().mode,'failed');assert.equal(f.progress().stage,0);assert.deepEqual(f.db.sqlite.prepare('SELECT * FROM users').all(),before);assert.equal(await runFreeTierTick(cron,{DB:f.binding}),undefined);
});
test('D1 budget is enforced before exhaustion; cleanup and terminal evidence have reserve',async t=>{
 const f=fixture(t);const {default:app}=await import('../src/index.js');const original=app.fetch;
 app.fetch=async function(_req,env){for(let i=0;i<60;i++)await env.DB.prepare('SELECT 1 n').first();throw Error('unreachable')};
 try{const r=await runFreeTierTick(cron,{DB:f.binding});assert.equal(r.passed,false);assert.equal(r.reason,'qa_d1_budget_exhausted');assert.ok(r.d1Calls<=50);assert.equal(f.row().mode,'failed');assert.equal(f.progress().stage,0);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);assert.equal(await runFreeTierTick(cron,{DB:f.binding}),undefined);}finally{app.fetch=original;}
});

test('actual scheduled handler requires noRetry before any DB access',async t=>{
 const f=fixture(t),before=f.row();let calls=0;
 await worker.scheduled(cron,{DB:f.binding});assert.deepEqual(f.row(),before);
 await assert.rejects(worker.scheduled({...cron,noRetry(){throw Error('no retry unavailable')}},{DB:f.binding}),/no retry unavailable/);assert.deepEqual(f.row(),before);
 const guarded={prepare(...args){assert.equal(calls,1);return f.binding.prepare(...args)},batch(...args){assert.equal(calls,1);return f.binding.batch(...args)}};
 await worker.scheduled({...cron,noRetry(){calls++}},{DB:guarded});assert.equal(calls,1);assert.equal(f.progress().stage,1);assert.equal(f.row().mode,'armed');
});
test('native scheduled probe receipt contract verifies all stages and rejects ambiguous outcome',async t=>{
 const {checkScheduledEvents}=await import('./fixtures/probe-core-free-tier-native-worker.mjs');
 const f=fixture(t);let dispatches=0;
 const local={async scheduled({cron}){let noRetry=false;dispatches++;await worker.scheduled({cron,noRetry(){noRetry=true}},{DB:f.binding});return {outcome:'ok',noRetry}},fetch:()=>worker.fetch()};
 const receipts=await checkScheduledEvents(f.binding,local);assert.equal(receipts.length,9);assert.equal(dispatches,10);
 const g=fixture(t);let failed=0;await assert.rejects(checkScheduledEvents(g.binding,{async scheduled(){failed++;return {outcome:'exceededCpu',noRetry:true}}}),/scheduled_runtime_failure/);assert.equal(failed,1);assert.equal(g.progress().stage,0);
});

test('Forge stage fails closed when prior verified Agent observation is removed',async t=>{
 const f=fixture(t);for(let i=0;i<7;i++)assert.equal((await runFreeTierTick(cron,{DB:f.binding})).passed,true);
 f.db.sqlite.prepare("DELETE FROM core_agent_effect_observations WHERE task_id='integrated-agent-success'").run();
 const r=await runFreeTierTick(cron,{DB:f.binding});assert.equal(r.stage,'forge_proof');assert.equal(r.passed,false);assert.equal(r.reason,'forge_verified_agent_prerequisite');assert.equal(f.row().mode,'failed');assert.equal(f.progress().stage,7);assert.equal(await runFreeTierTick(cron,{DB:f.binding}),undefined);assert.equal(f.db.sqlite.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);
});
