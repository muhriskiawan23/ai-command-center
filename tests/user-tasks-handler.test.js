import test from 'node:test';
import assert from 'node:assert/strict';
import { handleTasks } from '../src/tasks/handler.js';

const call = (env, user, init, path = '/api/tasks') => handleTasks(new Request('https://x.test' + path, init), env, async () => user);
const on = { BOR_TASKS_ENABLED: 'true', DB: {} };

test('gates: path, flag, login, origin, server-only actions', async () => {
  assert.equal(await call(on, null, {}, '/api/other'), null);
  assert.equal((await call({ DB: {} }, { id: 'a' })).status, 404);
  assert.equal((await call(on, null)).status, 401);
  assert.equal((await call(on, { id: 'a' }, { method: 'POST', body: '{}' })).status, 403);
  const init = { method: 'POST', headers: { Origin: 'https://x.test' }, body: '{"revision":1}' };
  assert.equal((await call(on, { id: 'a' }, init, '/api/tasks/abc/submit')).status, 404);
  assert.equal((await call(on, { id: 'a' }, { ...init, body: 'bukan json' })).status, 400);
});
