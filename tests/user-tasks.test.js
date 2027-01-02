import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createTaskService } from '../src/tasks/service.js';

function setup() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES(\'a\'),(\'b\')');
  for (const migration of ['0042_user_tasks.sql','0044_task_chat_requests.sql','0045_user_task_cancellation.sql']) sql.exec(readFileSync(new URL('../migrations/'+migration, import.meta.url), 'utf8'));
  const stmt = (q,v=[]) => ({bind:(...args)=>stmt(q,args),first:async()=>sql.prepare(q).get(...v)??null,all:async()=>({results:sql.prepare(q).all(...v)}),run:async()=>({meta:{changes:Number(sql.prepare(q).run(...v).changes)}})});
  const db = {prepare:q=>stmt(q),batch:async statements=>{sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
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
  assert.equal((await s.move('a', t.id, 'cancel', t)).status,'cancelled');
  await assert.rejects(s.move('a', t.id, 'submit', { revision: t.revision, result: 'late' }), { code: 'task_conflict' });
  await assert.rejects(s.create('a', { title: 'x', dueDate: '2026-02-30' }), { code: 'task_invalid' });
});

test('cancel is terminal in the service and retained in lists', async()=>{
  const s=setup();
  let t=await s.create('a',{title:'pending'});
  t=await s.move('a',t.id,'cancel',t);
  assert.equal(t.status,'cancelled');
  assert.equal((await s.listSummaries('a'))[0].status,'cancelled');
  await assert.rejects(s.move('a',t.id,'start',t),{code:'task_conflict'});
  await assert.rejects(s.move('a',t.id,'reopen',t),{code:'task_conflict'});
  await assert.rejects(s.move('b',t.id,'cancel',t),{code:'task_not_found'});
});

test('revision-aware edit and deletion reject stale UI writes and preserve old callers',async()=>{
  const s=setup();
  let t=await s.create('a',{title:'original'});
  t=await s.update('a',t.id,{title:'new',revision:t.revision});
  await assert.rejects(s.update('a',t.id,{title:'stale',revision:t.revision-1}),{code:'task_conflict'});
  await assert.rejects(s.remove('a',t.id,{revision:t.revision-1}),{code:'task_conflict'});
  await assert.rejects(s.remove('b',t.id,{revision:t.revision}),{code:'task_not_found'});
  assert.equal((await s.get('a',t.id)).title,'new');
  const run=await s.move('a',t.id,'start',t);
  await assert.rejects(s.remove('a',t.id,{revision:run.revision}),{code:'task_conflict'});
  const cancelled=await s.move('a',t.id,'cancel',run);
  await s.remove('a',t.id,{revision:cancelled.revision});
  assert.equal((await s.list('a')).length,0);
  const legacy=await s.create('a',{title:'legacy'});
  await s.update('a',legacy.id,{title:'still compatible'});await s.remove('a',legacy.id);
});
