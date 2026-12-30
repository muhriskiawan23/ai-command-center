import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs'; import { DatabaseSync } from 'node:sqlite';
import { tick, runJob, nextDaily } from '../src/automations/ai-jobs.js';

function setup() {
  const s = new DatabaseSync(':memory:'); s.exec(readFileSync(new URL('../staging/automations/ai-jobs-migrations/0001_ai_jobs.sql', import.meta.url), 'utf8'));
  const stmt = (sql, a = []) => ({ bind: (...x) => stmt(sql, x),
    run: async () => ({ meta: { changes: Number(s.prepare(sql).run(...a).changes) } }),
    all: async () => ({ results: s.prepare(sql).all(...a) }), first: async () => s.prepare(sql).get(...a) ?? null });
  const db = { prepare: stmt, batch: async l => { for (const x of l) await x.run(); } };
  const sent = [], notes = [];
  s.exec("INSERT INTO ai_jobs(id,user_id,prompt,kind,local_minute,next_run_at) VALUES('j','u','berita AI','daily',480,3600)");
  const opts = { execute: async () => 'rangkuman', notify: async (_, st) => notes.push(st), dailyLimit: async () => 5, now: 3600 };
  return { s, db, sent, notes, opts, q: { send: async m => sent.push(m) }, row: () => s.prepare('SELECT * FROM ai_job_runs').get() };
}

test('missing cost configuration must not call model', async () => {
  const {executeAiJob}=await import('../src/automations/ai-job-runtime.js');
  let calls=0;
  await executeAiJob({AI:{run:async()=>{calls++;return {response:'x'}}}},{prompt:'Tulis puisi'}).catch(()=>{});
  assert.equal(calls,0);
});
test('invalid daily limit must prohibit execution', async () => {
  const t=setup(); await tick(t.db,t.q,3600); let calls=0;
  await runJob(t.db,t.row().id,{...t.opts,dailyLimit:async()=>NaN,execute:async()=>{calls++;return 'x'}});
  assert.equal(calls,0);
});
test('retry after lease expiration must not duplicate paid dispatch', async () => {
  const t=setup(); await tick(t.db,t.q,3600); let calls=0; let unblock,entered;
  const begun=new Promise(r=>entered=r);
  const first=runJob(t.db,t.row().id,{...t.opts,execute:async j=>{await j.beforeModel();calls++;entered();await new Promise(r=>unblock=r);return 'x'}});
  await begun;
  await runJob(t.db,t.row().id,{...t.opts,now:4501,execute:async j=>{await j.beforeModel();calls++;return 'y'}});
  unblock(); await first;
  assert.equal(calls,1);
});

test('malformed or zero text cost budget must forbid paid search', async () => {
  const {executeAiJob}=await import('../src/automations/ai-job-runtime.js');
  for(const bad of ['garbage','0','-1','Infinity','0.0000001','0.100001']) {
    let calls=0;
    await executeAiJob({BOR_TEXT_AI_DAILY_USD_LIMIT:bad,SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',TAVILY_API_KEY:'synthetic-test-key',DB:setup().db,AI:{run:async()=>{throw Error('unexpected model')}}},{prompt:'cari berita AI terbaru',beforeModel:async()=>{},beforeSearch:async()=>{}},{search:async()=>{calls++;return {configured:false}}}).catch(()=>{});
    assert.equal(calls,0,bad);
  }
});
test('pause or cancel after search starts but before model dispatch', async () => {
  const t=setup(); await tick(t.db,t.q,3600); let calls=0;
  await runJob(t.db,t.row().id,{...t.opts,execute:async j=>{
    await j.beforeSearch();
    t.s.exec("UPDATE ai_jobs SET status='cancelled'");
    await j.beforeModel();calls++;return 'x';
  }});
  assert.equal(calls,0);
});
test('expired lease during search must not let stale worker dispatch model', async () => {
  const t=setup(); await tick(t.db,t.q,3600); let calls=0; let unblock,entered;
  const begun=new Promise(r=>entered=r);
  const first=runJob(t.db,t.row().id,{...t.opts,execute:async j=>{entered();await new Promise(r=>unblock=r);await j.beforeModel();calls++;return 'x'}});
  await begun;
  await runJob(t.db,t.row().id,{...t.opts,now:4501,execute:async j=>{await j.beforeModel();calls++;return 'y'}});
  unblock();await first;
  assert.equal(calls,1);
});

test('search dispatch is not repeated after failed or uncertain response', async () => {
  const t=setup(); await tick(t.db,t.q,3600); let calls=0;
  const o={...t.opts,execute:async j=>{await j.beforeSearch();calls++;throw Error('search_failed')}};
  assert.equal(await runJob(t.db,t.row().id,o),'failed');
  assert.equal(await runJob(t.db,t.row().id,{...o,now:9999}),'ignored');
  assert.equal(calls,1);
});
test('missing shared search budget prevents search before dispatch', async () => {
  const {executeAiJob}=await import('../src/automations/ai-job-runtime.js');
  let calls=0;
  const hit=async()=>{calls++;return {}};
  const env={BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',DB:setup().db,AI:{run:hit},SEARCH_PROVIDER:'tavily',TAVILY_API_KEY:'synthetic-test-key'};
  await assert.rejects(executeAiJob(env,{prompt:'cari berita AI terbaru',beforeSearch:hit,beforeModel:hit},{search:hit}),/search_budget_not_configured/);
  assert.equal(calls,0);
});
test('real text metering path, simulated provider, stores output with one paid boundary', async () => {
  const {executeAiJob}=await import('../src/automations/ai-job-runtime.js');
  const t=setup(); t.s.exec("CREATE TABLE daily_usage(day TEXT, subject TEXT, units INTEGER, updated_at INTEGER, PRIMARY KEY(day,subject))");
  await tick(t.db,t.q,3600); let calls=0;
  const env={BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',DB:t.db,AI:{run:async()=>{calls++;return {response:'hasil'}}}};
  t.s.exec("UPDATE ai_jobs SET prompt='Tulis ringkasan'");
  assert.equal(await runJob(t.db,t.row().id,{...t.opts,execute:j=>executeAiJob(env,j)}),'succeeded');
  assert.equal(calls,1); assert.equal(t.row().result,'hasil'); assert.equal(t.row().model_started,1);
  const usage=t.s.prepare('SELECT units FROM daily_usage').get();assert.ok(usage.units>0 && usage.units<=100000);
});
test('isolated worker ignores jobs outside synthetic pilot identity', async () => {
  const {runAiJobs}=await import('../src/automations/ai-job-runtime.js');
  const t=setup(); const hit=async()=>assert.fail('must not dispatch');
  await runAiJobs({BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'isolated_pilot_v1',BOR_AI_JOBS_DAILY_LIMIT:'1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',DB:t.db,AI:{run:hit},SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',TAVILY_API_KEY:'synthetic-test-key'},3600);
  assert.equal(t.s.prepare('SELECT count(*) n FROM ai_job_runs').get().n,0);
});
test('disabled worker does not touch DB and HTTP is closed', async () => {
  const worker=(await import('../src/automations/ai-job-pilot-worker.js')).default;
  assert.equal(worker.fetch().status,404);
  worker.scheduled({cron:'* * * * *',noRetry:()=>assert.fail()}, {},{waitUntil:()=>assert.fail()});
});
test('pilot runs one exact one-time fixture and never repeats model on further ticks', async () => {
  const {runAiJobs,PILOT_USER_ID,PILOT_JOB_ID}=await import('../src/automations/ai-job-runtime.js');
  const t=setup(); const now=Math.floor(Date.now()/1000);
  t.s.exec("CREATE TABLE daily_usage(day TEXT, subject TEXT, units INTEGER, updated_at INTEGER, PRIMARY KEY(day,subject))");
  t.s.prepare("INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at) VALUES(?,?,?,'once',?)").run(PILOT_JOB_ID,PILOT_USER_ID,'Tulis ringkasan',now);
  t.s.prepare("INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at) VALUES(?,?,?,'once',?)").run('other',PILOT_USER_ID,'Tulis ringkasan',now);
  let calls=0;
  const env={BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'isolated_pilot_v1',BOR_AI_JOBS_DAILY_LIMIT:'1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',DB:t.db,AI:{run:async()=>{calls++;return {response:'hasil'}}},SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',TAVILY_API_KEY:'synthetic-test-key'};
  await runAiJobs(env,now); await runAiJobs(env,now+60);
  assert.equal(calls,1);assert.equal(t.s.prepare('SELECT count(*) n FROM ai_job_runs').get().n,1);
  assert.equal(t.s.prepare('SELECT status FROM ai_job_runs').get().status,'succeeded');
});
test('full cron pilot: both real budget adapters, simulated Tavily HTTP and AI, persisted sources', async () => {
  const {runAiJobs,PILOT_USER_ID,PILOT_JOB_ID}=await import('../src/automations/ai-job-runtime.js');
  const t=setup(); const now=Math.floor(Date.now()/1000);
  for(const file of ['0002_daily_usage.sql','0011_search_provider_usage.sql']) t.s.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  t.s.prepare("INSERT INTO ai_jobs(id,user_id,prompt,kind,next_run_at) VALUES(?,?,?,'once',?)").run(PILOT_JOB_ID,PILOT_USER_ID,'Cari berita AI terbaru',now);
  let searches=0,models=0;
  const env={BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'isolated_pilot_v1',BOR_AI_JOBS_DAILY_LIMIT:'1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10',DB:t.db,SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2',TAVILY_API_KEY:'synthetic-test-key',
    SEARCH_FETCHER:async(url)=>{assert.equal(url,'https://api.tavily.com/search');searches++;return Response.json({results:[{url:'https://example.com/news/artificial-intelligence',title:'Synthetic evidence',content:'Synthetic article',published_date:new Date().toISOString()}]});},
    AI:{run:async(_model,payload)=>{models++;assert.match(payload.messages[0].content,/Synthetic evidence/);return {response:'Rangkuman [1]'};}}
  };
  await runAiJobs(env,now);await runAiJobs(env,now+60);
  assert.equal(searches,1);assert.equal(models,1);
  const row=t.s.prepare('SELECT * FROM ai_job_runs').get();
  assert.equal(row.status,'succeeded');assert.match(row.result,/https:\/\/example.com\/news\/artificial-intelligence/);
  assert.equal(row.search_started,1);assert.equal(row.model_started,1);
  assert.equal(t.s.prepare('SELECT attempts FROM search_provider_usage').get().attempts,1);
  assert.ok(t.s.prepare('SELECT units FROM daily_usage').get().units<=100000);
});
