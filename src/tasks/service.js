// User tasks. Every statement is scoped by owner; status changes are conditional.
export const TASK_LIMIT = 200;
const PRIORITIES = ['low', 'normal', 'high'];
// action -> [allowed current statuses, next status]
const MOVES = {
  start: [['todo', 'failed', 'review'], 'running'],
  submit: [['running'], 'review'],
  fail: [['running'], 'failed'],
  cancel: [['todo', 'running', 'review', 'failed'], 'cancelled'],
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
  dueDate: r.due_date, status: r.cancelled_at != null ? 'cancelled' : r.status, result: r.result, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at });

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
      const { results } = await db.prepare('SELECT id,project_id,title,priority,due_date,status,cancelled_at,revision,created_at,updated_at FROM user_tasks WHERE user_id=? ORDER BY updated_at DESC LIMIT ?').bind(owner, TASK_LIMIT).all();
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
      if (old.status === 'running' || old.status === 'cancelled') throw new TaskError('task_conflict', 409);
      const x = fields(input, old);
      // Optional revision from interactive editors; older chat clients remain compatible.
      if (Object.hasOwn(input, 'revision')) {
        if (!Number.isSafeInteger(input.revision) || input.revision < 0) bad();
        if (input.revision !== old.revision) throw new TaskError('task_conflict', 409);
      }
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
      // The existing status CHECK is preserved. Cancelled tasks use a separate
      // terminal marker, with physical 'done' preventing old chat code from retrying.
      const at = now();
      const update = db.prepare('UPDATE user_tasks SET status=?,cancelled_at=?,result=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=? AND revision=? AND cancelled_at IS NULL')
        .bind(to === 'cancelled' ? 'done' : to, to === 'cancelled' ? at : null, action === 'submit' ? result : old.result, at, id, owner, revision);
      if (action === 'cancel') {
        const [r] = await db.batch([update, db.prepare("UPDATE task_chat_requests SET state='complete',response=? WHERE user_id=? AND task_id=? AND state='running' AND EXISTS (SELECT 1 FROM user_tasks WHERE id=? AND user_id=? AND revision=? AND cancelled_at=?)")
          .bind('Task cancelled; late results are not saved.',owner,id,id,owner,revision+1,at)]);
        changed(r);
      } else changed(await update.run());
      return find(owner, id);
    },
    async remove(owner, id, { revision } = {}) {
      // Versioned deletion cannot remove work that changed since confirmation.
      if (revision !== undefined) {
        if (!Number.isSafeInteger(revision) || revision < 0) bad();
        const old = await find(owner, id);
        if (old.revision !== revision || old.status === 'running') throw new TaskError('task_conflict', 409);
        changed(await db.prepare('DELETE FROM user_tasks WHERE id=? AND user_id=? AND revision=? AND status<>?')
          .bind(id, owner, revision, 'running').run());
        return;
      }
      const r = await db.prepare('DELETE FROM user_tasks WHERE id=? AND user_id=?').bind(id, owner).run();
      if (r.meta.changes !== 1) throw new TaskError('task_not_found', 404);
    },
  };
}
