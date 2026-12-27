import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createTaskService } from '../src/tasks/service.js';

function setup() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES(\'a\'),(\'b\')');
  sql.exec(readFileSync(new URL('../migrations/0042_user_tasks.sql', import.meta.url), 'utf8'));
  const db = { prepare: q => ({ bind: (...v) => ({
    first: async () => sql.prepare(q).get(...v) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...v) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...v).changes) } }),
  }) }) };
  return createTaskService({ db });
}

test('create, run, revise, approve', async () => {
  const s = setup();
  let t = await s.create('a', { title: ' Draf promo ', dueDate: '2026-12-31', priority: 'high' });
  assert.equal(t.title, 'Draf promo');
  t = await s.move('a', t.id, 'start', t);
  t = await s.move('a', t.id, 'submit', { revision: t.revision, result: 'v1' });
  t = await s.move('a', t.id, 'start', t);
  t = await s.move('a', t.id, 'submit', { revision: t.revision, result: 'v2' });
  t = await s.move('a', t.id, 'approve', t);
  assert.deepEqual([t.status, t.result], ['done', 'v2']);
});

test('other accounts cannot read, change or delete', async () => {
  const s = setup();
  const t = await s.create('a', { title: 'x' });
  for (const op of [() => s.get('b', t.id), () => s.update('b', t.id, { title: 'y' }), () => s.remove('b', t.id)])
    await assert.rejects(op, { code: 'task_not_found' });
  assert.deepEqual(await s.list('b'), []);
});

test('late result after cancel is rejected; bad date refused', async () => {
  const s = setup();
  let t = await s.create('a', { title: 'x' });
  t = await s.move('a', t.id, 'start', t);
  await s.move('a', t.id, 'cancel', t);
  await assert.rejects(s.move('a', t.id, 'submit', { revision: t.revision, result: 'late' }), { code: 'task_conflict' });
  await assert.rejects(s.create('a', { title: 'x', dueDate: '2026-02-30' }), { code: 'task_invalid' });
});
