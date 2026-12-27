// User tasks. Every statement is scoped by owner; status changes are conditional.
export const TASK_LIMIT = 200;
const PRIORITIES = ['low', 'normal', 'high'];
// action -> [allowed current statuses, next status]
const MOVES = {
  start: [['todo', 'failed', 'review'], 'running'],
  submit: [['running'], 'review'],
  fail: [['running'], 'failed'],
  cancel: [['running'], 'todo'],
  approve: [['review'], 'done'],
  reopen: [['done'], 'todo'],
};
export class TaskError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const bad = () => { throw new TaskError('task_invalid', 400); };
const validDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

function fields(input, base) {
  if (!input || typeof input !== 'object') bad();
  const x = { ...base };
  for (const key of ['title', 'description', 'priority', 'dueDate', 'projectId']) if (key in input) x[key] = input[key];
  if (typeof x.title !== 'string' || !x.title.trim() || x.title.trim().length > 160) bad();
  if (typeof x.description !== 'string' || x.description.length > 4000) bad();
  if (!PRIORITIES.includes(x.priority)) bad();
  if (x.dueDate !== null && (typeof x.dueDate !== 'string' || !validDate(x.dueDate))) bad();
  if (x.projectId !== null && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(String(x.projectId))) bad();
  x.title = x.title.trim();
  return x;
}
const view = r => ({ id: r.id, projectId: r.project_id, title: r.title, description: r.description, priority: r.priority,
  dueDate: r.due_date, status: r.status, result: r.result, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at });

export function createTaskService({ db, now = () => Date.now(), newId = () => crypto.randomUUID() }) {
  const find = async (owner, id) => {
    const row = await db.prepare('SELECT * FROM user_tasks WHERE id=? AND user_id=?').bind(id, owner).first();
    if (!row) throw new TaskError('task_not_found', 404);
    return view(row);
  };
  const changed = r => { if (r.meta.changes !== 1) throw new TaskError('task_conflict', 409); };
  return {
    get: find,
    async list(owner) {
      const { results } = await db.prepare('SELECT * FROM user_tasks WHERE user_id=? ORDER BY updated_at DESC LIMIT ?').bind(owner, TASK_LIMIT).all();
      return results.map(view);
    },
    async listSummaries(owner) {
      const { results } = await db.prepare('SELECT id,project_id,title,priority,due_date,status,revision,created_at,updated_at FROM user_tasks WHERE user_id=? ORDER BY updated_at DESC LIMIT ?').bind(owner, TASK_LIMIT).all();
      return results.map(view);
    },
    async create(owner, input) {
      const x = fields(input, { title: '', description: '', priority: 'normal', dueDate: null, projectId: null });
      const id = newId(), t = now();
      const r = await db.prepare('INSERT INTO user_tasks(id,user_id,project_id,title,description,priority,due_date,created_at,updated_at) ' +
        'SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM user_tasks WHERE user_id=?) < ?')
        .bind(id, owner, x.projectId, x.title, x.description, x.priority, x.dueDate, t, t, owner, TASK_LIMIT).run();
      if (r.meta.changes !== 1) throw new TaskError('task_limit', 409);
      return find(owner, id);
    },
    async update(owner, id, input) {
      const old = await find(owner, id);
      if (old.status === 'running') throw new TaskError('task_conflict', 409);
      const x = fields(input, old);
      changed(await db.prepare('UPDATE user_tasks SET project_id=?,title=?,description=?,priority=?,due_date=?,revision=revision+1,updated_at=? ' +
        'WHERE id=? AND user_id=? AND revision=?').bind(x.projectId, x.title, x.description, x.priority, x.dueDate, now(), id, owner, old.revision).run());
      return find(owner, id);
    },
    // revision stops a late AI result from overwriting a cancelled or restarted run.
    async move(owner, id, action, { revision, result } = {}) {
      if (!Object.hasOwn(MOVES, action) || !Number.isSafeInteger(revision)) bad();
      if (action === 'submit' && (typeof result !== 'string' || !result.trim() || result.length > 60000)) bad();
      const [from, to] = MOVES[action];
      const old = await find(owner, id);
      if (!from.includes(old.status) || old.revision !== revision) throw new TaskError('task_conflict', 409);
      changed(await db.prepare('UPDATE user_tasks SET status=?,result=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=? AND revision=?')
        .bind(to, action === 'submit' ? result : old.result, now(), id, owner, revision).run());
      return find(owner, id);
    },
    async remove(owner, id) {
      const r = await db.prepare('DELETE FROM user_tasks WHERE id=? AND user_id=?').bind(id, owner).run();
      if (r.meta.changes !== 1) throw new TaskError('task_not_found', 404);
    },
  };
}
