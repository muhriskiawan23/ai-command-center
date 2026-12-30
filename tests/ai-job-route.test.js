import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs'; import { DatabaseSync } from 'node:sqlite';
import { handleAiJobRoute } from '../src/automations/ai-job-route.js';
import { tick } from '../src/automations/ai-jobs.js';

const T0 = Date.UTC(2026, 11, 30, 0, 0); // 07.00 WIB
function setup() {
  const s = new DatabaseSync(':memory:');
  for (const f of ['0001_ai_jobs', '0002_ai_job_schedules']) s.exec(readFileSync(new URL(`../staging/automations/ai-jobs-migrations/${f}.sql`, import.meta.url), 'utf8'));
  const stmt = (sql, a = []) => ({ bind: (...x) => stmt(sql, x), run: async () => ({ meta: { changes: Number(s.prepare(sql).run(...a).changes) } }),
    all: async () => ({ results: s.prepare(sql).all(...a) }), first: async () => s.prepare(sql).get(...a) ?? null });
  const env = { BOR_AI_JOBS_API_ENABLED: 'true', BOR_AI_JOBS_PROPOSAL_SECRET: 'test-server-only-proposal-secret-32chars', CHAT_LIMITER: { limit: async () => ({ success: true }) }, DB: { prepare: stmt, batch: async l => { for (const x of l) await x.run(); } } };
  const call = async (path, body, user = 'u1', plan = 'basic') => {
    const res = await handleAiJobRoute(new Request('https://x/api/automations' + path, body ? { method: 'POST' } : {}), env, {
      getSession: async () => ({ id: user }), activeSessionHash: async () => 'a'.repeat(64), readJsonRequest: async () => ({ body }),
      sameOrigin: () => true, resolvePlan: async () => plan, now: () => T0 });
    return { status: res.status, ...(await res.json()) };
  };
  const make = async (message, user, plan) => {
    const p = await call('/preview', { message, timezone: 'Asia/Jakarta', requestId: crypto.randomUUID() }, user, plan);
    return call('/confirm', { proposal: p.proposal, confirm: true }, user, plan);
  };
  return { s, env, call, make };
}
const CMD = 'Setiap pagi jam 08.00, cari berita AI terbaru dan buatkan rangkumannya';

test('chat ke jadwal, lalu berulang tiap hari', async () => {
  const t = setup();
  assert.equal((await t.make(CMD)).status, 201);
  const job = t.s.prepare('SELECT * FROM ai_jobs').get();
  assert.equal(job.prompt, 'cari berita AI terbaru dan buatkan rangkumannya');
  assert.equal(job.next_run_at, T0 / 1000 + 3600);
  await tick(t.env.DB, { send: async () => {} }, job.next_run_at);
  assert.equal(t.s.prepare('SELECT next_run_at n FROM ai_jobs').get().n, job.next_run_at + 86400);
});
test('mingguan, pause, resume, cancel, dan pemilik lain ditolak', async () => {
  const t = setup(); const { automation } = await t.make('jadwalkan setiap senin jam 9 rangkum agenda');
  assert.equal((await t.call('/pause', { id: automation.id }, 'u2')).status, 404);
  for (const a of ['pause', 'resume', 'cancel']) assert.equal((await t.call('/' + a, { id: automation.id })).status, 200);
  assert.equal((await t.call('/resume', { id: automation.id })).status, 409);
});
test('limit Basic dan Pro', async () => {
  const t = setup();
  for (let i = 0; i < 5; i++) assert.equal((await t.make(CMD)).status, 201);
  assert.equal((await t.make(CMD)).error, 'plan_job_limit');
  assert.equal((await t.make(CMD, 'u1', 'pro')).status, 201);
});
test('obrolan biasa dan proposal milik user lain ditolak', async () => {
  const t = setup();
  assert.equal((await t.call('/preview', { message: 'berita AI apa hari ini?', timezone: 'Asia/Jakarta', requestId: crypto.randomUUID() })).error, 'not_automation_command');
  const p = await t.call('/preview', { message: CMD, timezone: 'Asia/Jakarta', requestId: crypto.randomUUID() });
  assert.equal((await t.call('/confirm', { proposal: p.proposal, confirm: true }, 'u2')).status, 409);
});

test('runner multi-user: tiap user jalan, kuota per user, job pause dilewati', async () => {
  const { runMultiUserAiJobs } = await import('../src/automations/ai-job-runtime.js');
  const t = setup(); Object.assign(t.env, { BOR_AI_JOBS_ENABLED: 'true', BOR_AI_JOBS_RUNTIME_MODE: 'multi_user_v1', BOR_TEXT_AI_DAILY_USD_LIMIT: '0.10' });
  await t.make(CMD, 'u1'); await t.make(CMD, 'u2');
  const paused = await t.make(CMD, 'u3'); await t.call('/pause', { id: paused.automation.id }, 'u3');
  const ran = [];
  await runMultiUserAiJobs(t.env, { now: T0 / 1000 + 3600, resolvePlan: async () => 'basic', execute: async (_, j) => { ran.push(j.userId); return 'ok'; } });
  assert.deepEqual(ran.sort(), ['u1', 'u2']);
  // u1 sudah memakai 5 eksekusi dalam 24 jam.
  const now = Math.floor(Date.now() / 1000);
  t.s.prepare("UPDATE ai_jobs SET next_run_at=? WHERE user_id='u1'").run(now);
  for (let i = 0; i < 5; i++) t.s.prepare("INSERT INTO ai_job_runs(id,job_id,user_id,due_at,status,started_at) SELECT ?,id,user_id,?,'succeeded',? FROM ai_jobs WHERE user_id='u1'").run('old' + i, i, now - 60);
  await runMultiUserAiJobs(t.env, { now, resolvePlan: async () => 'basic', execute: async () => assert.fail() });
  assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE error='quota_exceeded'").get().n, 1);
});

test('rejects free or unknown plans, missing server proposal key, and tampering', async () => {
  const t = setup();
  assert.equal((await t.make(CMD,'free','free')).error,'plan_not_eligible');
  assert.equal((await t.make(CMD,'unknown','unknown')).error,'plan_not_eligible');
  const p = await t.call('/preview',{message:CMD,timezone:'Asia/Jakarta',requestId:crypto.randomUUID()});
  assert.equal((await t.call('/confirm',{proposal:p.proposal.replace('berita AI','berita spam'),confirm:true})).status,409);
  delete t.env.BOR_AI_JOBS_PROPOSAL_SECRET;
  assert.equal((await t.call('/preview',{message:CMD,timezone:'Asia/Jakarta',requestId:crypto.randomUUID()})).status,503);
});
test('multi-user requires authoritative plan resolver and restricts scope', async () => {
  const {runMultiUserAiJobs}=await import('../src/automations/ai-job-runtime.js');
  const t=setup();Object.assign(t.env,{BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'multi_user_v1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10'});
  await t.make(CMD,'u1');await t.make(CMD,'u2');
  const now=T0/1000+3600;
  await assert.rejects(runMultiUserAiJobs(t.env,{now}),/plan_resolver_not_configured/);
  assert.equal(t.s.prepare('SELECT count(*) n FROM ai_job_runs').get().n,0);
  const ran=[];
  await runMultiUserAiJobs(t.env,{now,clock:()=>now,userIds:['u1'],resolvePlan:async()=> 'basic',execute:async(_,j)=>{ran.push(j.userId);return 'ok'}});
  assert.deepEqual(ran,['u1']);
  assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE user_id='u2'").get().n,0);
  await runMultiUserAiJobs(t.env,{now,clock:()=>now,userIds:['u2'],resolvePlan:async()=> 'free',execute:async()=>assert.fail()});
  assert.equal(t.s.prepare("SELECT error FROM ai_job_runs WHERE user_id='u2'").get().error,'quota_exceeded');
});
test('Basic quota 5 and Pro quota 10 are actually enforced independently',async()=>{
  const {planLimits}=await import('../src/automations/ai-job-schedule.js');
  const {runJob}=await import('../src/automations/ai-jobs.js');
  const t=setup(), now=T0/1000;
  for(const [owner,plan,max] of [['basic-owner','basic',5],['pro-owner','pro',10]]){
    const {automation}=await t.make(CMD,owner,plan);
    for(let i=0;i<max+2;i++){
      const id=owner+i;
      t.s.prepare("INSERT INTO ai_job_runs(id,job_id,user_id,due_at) VALUES(?,?,?,?)").run(id,automation.id,owner,now+i);
      await runJob(t.env.DB,id,{now, dailyLimit:async()=>planLimits(plan).runsPerDay,execute:async()=> 'ok',notify:async()=>{}});
    }
    assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE user_id=? AND status='succeeded'").get(owner).n,max);
    assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE user_id=? AND error='quota_exceeded'").get(owner).n,2);
  }
});
test('invalid recurring schedule does not block another user',async()=>{
  const t=setup();await t.make(CMD,'bad');await t.make(CMD,'good');
  t.s.prepare("UPDATE ai_jobs SET schedule_json='not-json' WHERE user_id='bad'").run();
  await tick(t.env.DB,{send:async()=>{}},T0/1000+3600);
  assert.equal(t.s.prepare("SELECT status FROM ai_jobs WHERE user_id='bad'").get().status,'paused');
  assert.equal(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE user_id='good'").get().n,1);
});

test('edit only paused automation, explicit signed confirmation, no other owner',async()=>{
 const t=setup();const {automation}=await t.make(CMD);
 const req=()=>({message:'Setiap pagi jam 09.00, tulis ringkasan',timezone:'Asia/Jakarta',requestId:crypto.randomUUID(),editId:automation.id});
 assert.equal((await t.call('/preview',req())).status,409);
 await t.call('/pause',{id:automation.id});
 assert.equal((await t.call('/preview',req(),'u2')).status,409);
 const p=await t.call('/preview',req());
 assert.equal(p.kind,'automation_proposal');
 assert.equal((await t.call('/confirm',{proposal:p.proposal,confirm:true})).status,200);
 const row=t.s.prepare('SELECT prompt,status FROM ai_jobs').get();
 assert.equal(row.prompt,'tulis ringkasan');assert.equal(row.status,'paused');
});

test('registered Free/Basic/Pro creation caps and downgrade resume/dispatch',async()=>{
  const {runMultiUserAiJobs}=await import('../src/automations/ai-job-runtime.js');
  const t=setup();
  for(const [owner,plan,max] of [['trial','registered_trial',1],['basic','basic',5],['pro','pro',10]]){
    for(let i=0;i<max;i++)assert.equal((await t.make(CMD,owner,plan)).status,201);
    assert.equal((await t.make(CMD,owner,plan)).error,'plan_job_limit');
  }
  const owner='basic', id=t.s.prepare("SELECT id FROM ai_jobs WHERE user_id=? LIMIT 1").get(owner).id;
  await t.call('/pause',{id},owner,'basic');
  assert.equal((await t.call('/resume',{id},owner,'registered_trial')).error,'plan_job_limit');
  Object.assign(t.env,{BOR_AI_JOBS_ENABLED:'true',BOR_AI_JOBS_RUNTIME_MODE:'multi_user_v1',BOR_TEXT_AI_DAILY_USD_LIMIT:'0.10'});
  const now=T0/1000+3600;
  await runMultiUserAiJobs(t.env,{now,clock:()=>now,userIds:[owner],resolvePlan:async()=> 'registered_trial',execute:async()=>assert.fail('downgrade must block dispatch')});
  assert.ok(t.s.prepare("SELECT count(*) n FROM ai_job_runs WHERE user_id=? AND error='plan_job_limit'").get(owner).n>0);
  assert.equal(t.s.prepare("SELECT count(*) n FROM ai_jobs WHERE user_id=? AND status='active'").get(owner).n,4);
});
