// /api/tasks — off unless BOR_TASKS_ENABLED="true". Status moves made by AI
// (submit, fail) are server-only and deliberately not exposed here.
import { json, readBoundedResponseText } from '../http.js';
import { createTaskService, TaskError } from './service.js';

const BASE = '/api/tasks';
const USER_ACTIONS = ['approve', 'reopen', 'cancel'];
const fail = (code, status, extra) => json({ code }, status, extra);

export async function handleTasks(request, env, getUser) {
  const url = new URL(request.url);
  if (url.pathname !== BASE && !url.pathname.startsWith(BASE + '/')) return null;
  if (env.BOR_TASKS_ENABLED !== 'true' || !env.DB) return fail('task_unavailable', 404);
  const method = request.method;
  if (method !== 'GET' && (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site'))
    return fail('task_origin', 403);
  try {
    const user = await getUser();
    if (!user) return fail('auth_required', 401);
    const tasks = createTaskService({ db: env.DB });
    const [id, action, ...rest] = url.pathname.slice(BASE.length + 1).split('/');
    if (rest.length || (id && !/^[A-Za-z0-9-]{1,80}$/.test(id))) return fail('task_not_found', 404);
    const body = async () => {
      const text = await readBoundedResponseText(request, 32768);
      if (text === null) throw new TaskError('task_too_large', 413);
      try { return JSON.parse(text); } catch { throw new TaskError('task_invalid', 400); }
    };
    if (!id) {
      if (method === 'GET') return json({ tasks: url.searchParams.get('summary') === '1' ? await tasks.listSummaries(user.id) : await tasks.list(user.id) });
      if (method === 'POST') return json({ task: await tasks.create(user.id, await body()) }, 201);
      return fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    }
    if (action) {
      if (method !== 'POST' || !USER_ACTIONS.includes(action)) return fail('task_not_found', 404);
      return json({ task: await tasks.move(user.id, id, action, { revision: (await body())?.revision }) });
    }
    if (method === 'GET') return json({ task: await tasks.get(user.id, id) });
    if (method === 'PATCH') return json({ task: await tasks.update(user.id, id, await body()) });
    if (method === 'DELETE') {
      const expected = url.searchParams.get('revision');
      if (expected !== null && !/^\d{1,16}$/.test(expected)) return fail('task_invalid', 400);
      await tasks.remove(user.id, id, expected === null ? {} : { revision: Number(expected) });
      return json({ deleted: true });
    }
    return fail('method_not_allowed', 405, { Allow: 'GET, PATCH, DELETE' });
  } catch (error) {
    if (error instanceof TaskError) return fail(error.code, error.status);
    console.error('tasks_failed', error?.name || 'unknown');
    return fail('task_unavailable', 503);
  }
}
