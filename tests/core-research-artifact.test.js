import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../src/index.js';
import { publishResearchEvidence, readSessionBoundStudioEvidence } from '../src/core/research-artifact.js';
import { summarizeResearchEvidence } from '../src/core/tiered-research-bridge.js';
import { buildResearchContext } from '../src/research.js';
import { createTaskJournal } from '../evaluation/core-task-journal.js';
import { createD1, seedSession } from './e2e/harness.js';

const producer = { userId: 'owner', workspaceId: 'workspace', taskId: 'research-task', revision: 2, receiptRef: 'research-receipt' };
const lookupPath = '/api/core/studio/research-artifact';
const rawSearch = {
  configured: true, provider: 'tavily', mode: 'news',
  results: [{ ok: true, url: 'https://fixture.example/article', host: 'fixture.example',
    title: 'Private fixture title', description: 'Private fixture excerpt', sourceType: 'news' }]
};
const evidence = summarizeResearchEvidence(rawSearch, buildResearchContext(rawSearch, 17)).evidence;

function fixture(t, outcome = 'succeeded', capability = 'research') {
  const DB = createD1();
  t.after(() => DB.sqlite.close());
  const owner = seedSession(DB, { id: 'owner', email: 'owner@example.invalid' });
  const other = seedSession(DB, { id: 'other', email: 'other@example.invalid' });
  for (const file of ['core-workspace-schema.sql', 'core-task-journal.sql', 'core-artifact-handoff.sql', 'core-research-evidence.sql']) {
    DB.sqlite.exec(readFileSync(new URL('../evaluation/' + file, import.meta.url), 'utf8'));
  }
  DB.sqlite.exec(`
    INSERT INTO core_workspaces VALUES ('workspace','owner','Research',1),('other-workspace','owner','Other',1),('foreign-workspace','other','Foreign',1);
    INSERT INTO core_tasks VALUES ('research-task','owner','workspace','r1',1),('studio-task','owner','workspace','r2',1),
      ('agent-task','owner','workspace','r3',1),('other-task','owner','other-workspace','r4',1),
      ('foreign-task','other','foreign-workspace','r5',1)`);
  const journal = createTaskJournal(DB.sqlite);
  const plan = capability => ({ steps: [{ id: 'step', capability, action: capability + '.fixture', dependsOn: [] }] });
  journal.create(producer, plan(capability));
  journal.append(producer, 'start', { taskId: producer.taskId, type: 'start', expectedRevision: 0, stepId: 'step',
    runId: 'run', admissionRef: 'admission' });
  journal.append(producer, 'finish', { taskId: producer.taskId, type: 'finish', expectedRevision: 1, stepId: 'step',
    runId: 'run', receiptRef: producer.receiptRef, outcome });
  journal.create({ ...producer, taskId: 'studio-task' }, plan('studio'));
  journal.create({ ...producer, taskId: 'agent-task' }, plan('agent'));
  journal.create({ ...producer, workspaceId: 'other-workspace', taskId: 'other-task' }, plan('studio'));
  journal.create({ userId: 'other', workspaceId: 'foreign-workspace', taskId: 'foreign-task' }, plan('studio'));
  const env = { DB, BOR_CORE_RESEARCH_HANDOFF_ENABLED: 'true',
    CHAT_LIMITER: { limit: async ({ key }) => {
      assert.match(key, /^core-research-artifact:(owner|other)$/);
      return { success: true };
    } } };
  return { DB, env, owner, other };
}

const query = (ref, scope = {}) => new URLSearchParams({ workspaceId: 'workspace', taskId: 'studio-task', ...ref, ...scope });
function read(env, params, token, method = 'GET') {
  return worker.fetch(new Request('https://example.test' + lookupPath + '?' + params, {
    method, headers: token ? { Cookie: '__Host-borai_session=' + token } : {}
  }), env);
}

test('actual Research renderer publishes a receipt-bound artifact consumed by the authenticated Studio route', async t => {
  const { DB, env, owner } = fixture(t);
  const noisy = { ...evidence, prompt: 'discard prompt', sources: evidence.sources.map(source => ({ ...source, url: 'https://discard.example' })) };
  const ref = await publishResearchEvidence(DB, producer, noisy);
  const response = await read(env, query(ref), owner);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const body = await response.json();
  assert.deepEqual(body.artifact, { ...ref, producerTaskId: producer.taskId, producerRevision: 2,
    receiptRef: producer.receiptRef, evidence });
  assert.doesNotMatch(JSON.stringify(body), /https|Private|discard/);
  assert.deepEqual(await publishResearchEvidence(DB, producer, evidence), ref);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_research_evidence').get().n, 1);
  await assert.rejects(publishResearchEvidence(DB, producer, { ...evidence, status: 'partial' }), /publication_rejected/);
  assert.deepEqual((await (await read(env, query(ref), owner)).json()).artifact.evidence, evidence);
  DB.sqlite.exec("UPDATE core_task_events SET event_json=json_set(event_json,'$.runId','different') WHERE revision=2");
  assert.equal((await read(env, query(ref), owner)).status, 404);
  await assert.rejects(publishResearchEvidence(DB, producer, evidence), /publication_rejected/);
});

test('invalid or failed receipts and other producer capabilities cannot write rows', async t => {
  for (const [outcome, capability, scopes] of [
    ['succeeded', 'research', [{ ...producer, revision: 1 }, { ...producer, receiptRef: 'wrong' }, { ...producer, userId: 'other' }]],
    ['failed', 'research', [producer]],
    ['succeeded', 'agent', [producer]]
  ]) {
    const { DB } = fixture(t, outcome, capability);
    for (const scope of scopes) await assert.rejects(publishResearchEvidence(DB, scope, evidence), /publication_rejected/);
    await assert.rejects(publishResearchEvidence(DB, producer, { ...evidence, sources: [] }), /invalid_research_evidence/);
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_artifacts').get().n, 0);
  }
});

test('route rejects unrelated tasks, workspace and account before returning any artifact', async t => {
  const { DB, env, owner, other } = fixture(t);
  const ref = await publishResearchEvidence(DB, producer, evidence);
  for (const [token, scope] of [
    [other, {}], [owner, { taskId: 'agent-task' }], [owner, { taskId: producer.taskId }],
    [owner, { taskId: 'other-task', workspaceId: 'other-workspace' }],
    [owner, { digest: 'f'.repeat(64) }]
  ]) assert.equal((await read(env, query(ref, scope), token)).status, 404);
  assert.equal((await read(env, query(ref), null)).status, 401);
  assert.equal((await read(env, query(ref, { userId: 'other' }), owner)).status, 400);
  assert.equal((await read(env, query(ref), owner, 'POST')).status, 405);
  assert.equal((await read({ ...env, BOR_CORE_RESEARCH_HANDOFF_ENABLED: undefined }, query(ref), owner)).status, 404);
  const limited = await read({ ...env, CHAT_LIMITER: { limit: async () => ({ success: false }) } }, query(ref), owner);
  assert.equal(limited.status, 429);
});

test('atomic publication rolls back on payload failure and read rejects changed bytes', async t => {
  const { DB, env, owner } = fixture(t);
  DB.sqlite.exec("CREATE TRIGGER publication_failure BEFORE INSERT ON core_research_evidence BEGIN SELECT RAISE(ABORT,'fixture storage failure'); END");
  await assert.rejects(publishResearchEvidence(DB, producer, evidence), /fixture storage failure/);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_artifacts').get().n, 0);
  DB.sqlite.exec('DROP TRIGGER publication_failure');
  const ref = await publishResearchEvidence(DB, producer, evidence);
  DB.sqlite.prepare("UPDATE core_research_evidence SET evidence_json='{}'").run();
  const response = await read(env, query(ref), owner);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Bukti riset belum tersedia.', code: 'core_research_evidence_unavailable' });
  DB.sqlite.prepare('DELETE FROM core_tasks WHERE id=?').run(producer.taskId);
  assert.equal((await read(env, query(ref), owner)).status, 404);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_research_evidence').get().n, 0);
});

test('inconsistent producer revision blocks Worker handoff and new publication', async t => {
  const { DB, env, owner } = fixture(t);
  const ref = await publishResearchEvidence(DB, producer, evidence);
  DB.sqlite.exec("UPDATE core_task_journals SET revision=3 WHERE task_id='research-task'");
  assert.equal((await read(env, query(ref), owner)).status, 404);
  await assert.rejects(publishResearchEvidence(DB, producer, evidence), /publication_rejected/);
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_research_evidence').get().n, 1);
  DB.sqlite.exec("UPDATE core_task_journals SET revision=2 WHERE task_id='research-task'");
  assert.equal((await read(env, query(ref), owner)).status, 200);
});
test('surplus event or missing revision prevents a first publication', async t => {
  for (const corrupt of [
    "INSERT INTO core_task_events SELECT user_id,workspace_id,task_id,3,'surplus',event_json FROM core_task_events WHERE task_id='research-task' AND revision=1",
    "UPDATE core_task_events SET revision=3 WHERE task_id='research-task' AND revision=1"
  ]) {
    const { DB } = fixture(t);
    DB.sqlite.exec(corrupt);
    await assert.rejects(publishResearchEvidence(DB, producer, evidence), /publication_rejected/);
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_artifacts').get().n, 0);
    assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_research_evidence').get().n, 0);
  }
});


test('Worker handoff suppresses artifact when owner session is revoked during request', async t => {
  const { DB, env, owner } = fixture(t);
  const ref = await publishResearchEvidence(DB, producer, evidence);
  assert.equal((await read(env, query(ref), owner)).status, 200);
  env.CHAT_LIMITER.limit = async () => {
    DB.sqlite.prepare('DELETE FROM sessions WHERE user_id=?').run('owner');
    return { success: true };
  };
  const response = await read(env, query(ref), owner);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { error: 'Masuk untuk melihat bukti riset.' });
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM core_research_evidence').get().n, 1);
});

test('session-bound workspace adapter stops before artifact read when session revoked', async t => {
 const { DB } = fixture(t);
 const ref = await publishResearchEvidence(DB, producer, evidence);
 const forbiddenDB = { prepare(){ throw Error('artifact read must not run'); } };
 const scope = {userId:'owner', workspaceId:'workspace', targetTaskId:'studio-task'};
 assert.deepEqual(await readSessionBoundStudioEvidence(forbiddenDB,scope,ref,async()=>null),{status:'unauthorized'});
 assert.deepEqual(await readSessionBoundStudioEvidence(forbiddenDB,scope,ref,async()=>({id:'other'})),{status:'unauthorized'});
});
test('session-bound workspace adapter denies artifact revoked between evidence reads', async t => {
 const { DB } = fixture(t);
 const ref = await publishResearchEvidence(DB, producer, evidence);
 const scope = {userId:'owner', workspaceId:'workspace', targetTaskId:'studio-task'};
 let reads=0;
 const r=await readSessionBoundStudioEvidence(DB,scope,ref,async()=>{
  if(++reads===2) DB.sqlite.prepare('DELETE FROM core_tasks WHERE id=?').run(producer.taskId);
  return {id:'owner'};
 });
 assert.deepEqual(r,{status:'not_found',artifact:null});
});
