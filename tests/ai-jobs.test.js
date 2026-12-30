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
test('jam 08.00 WIB = 01.00 UTC', () => { assert.equal(nextDaily(0, 480, 420), 3600); assert.equal(nextDaily(3600, 480, 420), 90000); });
test('tidak dobel walau tick dan queue terulang', async () => {
  const t = setup(); await tick(t.db, t.q, 3600); await tick(t.db, t.q, 3601);
  assert.equal(t.s.prepare('SELECT count(*) n FROM ai_job_runs').get().n, 1);
  assert.equal(await runJob(t.db, t.sent[0].runId, t.opts), 'succeeded');
  assert.equal(await runJob(t.db, t.sent[1].runId, t.opts), 'ignored');
  assert.equal(t.row().result, 'rangkuman'); assert.deepEqual(t.notes, ['succeeded']);
});
test('retry 3x lalu gagal, notifikasi sekali', async () => {
  const t = setup(); await tick(t.db, t.q, 3600);
  const o = { ...t.opts, execute: async () => { throw Error('provider down'); } };
  for (const want of ['queued', 'queued', 'failed']) assert.equal(await runJob(t.db, t.row().id, o), want);
  assert.deepEqual(t.notes, ['failed']);
});
test('cancel dan kuota menghentikan eksekusi', async () => {
  const a = setup(); await tick(a.db, a.q, 3600); a.s.exec("UPDATE ai_jobs SET status='cancelled'");
  assert.equal(await runJob(a.db, a.row().id, a.opts), 'skipped');
  const b = setup(); await tick(b.db, b.q, 3600);
  assert.equal(await runJob(b.db, b.row().id, { ...b.opts, dailyLimit: async () => 0 }), 'failed');
  assert.equal(b.row().error, 'quota_exceeded');
});
test('pencarian gagal: model tidak dipanggil', async () => {
  const { executeAiJob } = await import('../src/automations/ai-job-runtime.js');
  let called = 0;
  const env = { BOR_TEXT_AI_DAILY_USD_LIMIT: '0.10', SEARCH_PROVIDER:'tavily', SEARCH_SHARED_BUDGET_ENABLED:'true', SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'2', TAVILY_API_KEY:'synthetic-test-key', DB:setup().db, AI: { run: async () => { called++; return { response: 'x' }; } } };
  await assert.rejects(executeAiJob(env, { prompt: 'cari berita AI terbaru', beforeModel:async()=>{}, beforeSearch:async()=>{} }, { search: async () => ({ configured: false, results: [] }) }), /search_failed/);
  assert.equal(called, 0);
});
test('tanpa batas biaya: tidak ada pencarian maupun panggilan model', async () => {
  const { executeAiJob } = await import('../src/automations/ai-job-runtime.js');
  let called = 0; const hit = async () => { called++; return {}; };
  await assert.rejects(executeAiJob({ AI: { run: hit } }, { prompt: 'halo' }, { search: hit }), /budget_not_configured/);
  assert.equal(called, 0);
});
test('kuota tidak valid menutup akses', async () => {
  for (const bad of [NaN, undefined, Infinity, -1, 1.5]) {
    const t = setup(); await tick(t.db, t.q, 3600);
    assert.equal(await runJob(t.db, t.row().id, { ...t.opts, dailyLimit: async () => bad, execute: async () => assert.fail() }), 'failed');
  }
});
test('model sudah dipanggil: error tidak diulang', async () => {
  const t = setup(); await tick(t.db, t.q, 3600); let calls = 0;
  const o = { ...t.opts, execute: async j => { await j.beforeModel(); calls++; throw Error('timeout'); } };
  assert.equal(await runJob(t.db, t.row().id, o), 'failed');
  assert.equal(await runJob(t.db, t.row().id, o), 'ignored'); assert.equal(calls, 1);
});
test('gagal menyimpan hasil: model tidak dipanggil lagi', async () => {
  const t = setup(); await tick(t.db, t.q, 3600); let calls = 0;
  const o = { ...t.opts, execute: async j => { await j.beforeModel(); calls++; return 'ok'; } };
  const broken = { ...t.db, prepare: sql => { if (sql.includes('result=?')) throw Error('d1_down'); return t.db.prepare(sql); } };
  await assert.rejects(runJob(broken, t.row().id, o), /d1_down/);
  assert.equal(await runJob(t.db, t.row().id, { ...o, now: 9999 }), 'failed');
  assert.equal(t.row().error, 'outcome_unknown'); assert.equal(calls, 1);
});
