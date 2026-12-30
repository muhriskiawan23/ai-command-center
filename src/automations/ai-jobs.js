import { nextRun } from './ai-job-schedule.js';
// Waktu dalam detik epoch. db = binding D1.
export const MAX_ATTEMPTS = 3;
const LEASE = 900;

export function nextDaily(after, localMinute, offsetMin) {
  const off = offsetMin * 60;
  let t = Math.floor((after + off) / 86400) * 86400 + localMinute * 60 - off;
  while (t <= after) t += 86400;
  return t;
}

// Dipanggil cron tiap menit: buat run, majukan jadwal, kirim ke queue.
export async function tick(db, queue, now, { userId = null, jobId = null, limit = 3 } = {}) {
  const { results: due } = await db.prepare(
    "SELECT * FROM ai_jobs WHERE status='active' AND next_run_at<=? AND (? IS NULL OR user_id=?) AND (? IS NULL OR id=?) ORDER BY next_run_at,id LIMIT ?").bind(now,userId,userId,jobId,jobId,limit).all();
  for (const j of due) {
    let next;
    try { next = j.kind !== 'daily' ? null : j.schedule_json ? nextRun(j.schedule_json, now)
      : nextDaily(now, j.local_minute, j.utc_offset_min); }
    catch {
      await db.prepare("UPDATE ai_jobs SET status='paused' WHERE id=? AND status='active' AND next_run_at=?").bind(j.id,j.next_run_at).run();
      continue;
    }
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO ai_job_runs(id,job_id,user_id,due_at)
        SELECT ?,id,user_id,next_run_at FROM ai_jobs WHERE id=? AND status='active' AND next_run_at=?`)
        .bind(crypto.randomUUID(), j.id, j.next_run_at),
      db.prepare("UPDATE ai_jobs SET next_run_at=?, status=? WHERE id=? AND status='active' AND next_run_at=?")
        .bind(next, next === null ? 'done' : 'active', j.id, j.next_run_at),
    ]);
  }
  // Termasuk run yang gagal terkirim atau worker-nya mati di tengah jalan.
  const { results: pending } = await db.prepare(
    "SELECT id FROM ai_job_runs WHERE (status='queued' OR (status='running' AND lease_until<?)) AND (? IS NULL OR user_id=?) AND (? IS NULL OR job_id=?) ORDER BY due_at,id LIMIT ?").bind(now,userId,userId,jobId,jobId,limit).all();
  for (const r of pending) await queue.send({ runId: r.id });
}

// Dipanggil consumer queue. execute = pemanggil AI + tools; dailyLimit = kuota plan user.
export async function runJob(db, runId, { execute, notify, dailyLimit, jobLimit, now, clock = () => now }) {
  const lease = crypto.randomUUID();
  const claim = await db.prepare(
    `UPDATE ai_job_runs SET status='running', attempts=attempts+1, lease=?, lease_until=?, started_at=COALESCE(started_at,?)
     WHERE id=? AND (status='queued' OR (status='running' AND lease_until<?))`)
    .bind(lease, now + LEASE, now, runId, now).run();
  if (!claim.meta.changes) return 'ignored';
  const run = await db.prepare(
    "SELECT r.*, j.prompt, j.status AS job_status FROM ai_job_runs r JOIN ai_jobs j ON j.id=r.job_id AND j.user_id=r.user_id WHERE r.id=?").bind(runId).first();
  const finish = async (status, result = null, error = null) => {
    const u = await db.prepare(
      "UPDATE ai_job_runs SET status=?, result=?, error=?, lease=NULL, lease_until=NULL WHERE id=? AND lease=?")
      .bind(status, result, error, runId, lease).run();
    if (!u.meta.changes) return 'ignored';
    // Notifikasi gagal tidak boleh membuat AI dijalankan ulang.
    if (u.meta.changes && (status === 'succeeded' || status === 'failed'))
      await notify(run, status).catch(e => console.error(JSON.stringify({ runId, notify: e.message })));
    return status;
  };
  if (!run) return finish('failed', null, 'job_missing');
  if (run.job_status === 'paused' || run.job_status === 'cancelled') return finish('skipped', null, run.job_status);
  if (run.model_started || run.search_started) return finish('failed', null, 'outcome_unknown');
  if (run.attempts > MAX_ATTEMPTS) return finish('failed', null, 'max_attempts');
  const limit = await dailyLimit(run.user_id);
  const used = await db.prepare(
    "SELECT count(*) AS n FROM ai_job_runs WHERE user_id=? AND id<>? AND started_at>? AND status IN ('running','succeeded','failed') AND (error IS NULL OR error<>'quota_exceeded')")
    .bind(run.user_id, runId, now - 86400).first();
  if (!Number.isSafeInteger(limit) || limit <= 0 || !(used.n < limit)) return finish('failed', null, 'quota_exceeded');
  // Downgrade: preserve existing schedules, but fail closed while active jobs exceed current entitlement.
  async function withinJobLimit() {
    if(!jobLimit)return true;
    const max=await jobLimit(run.user_id);
    if(!Number.isSafeInteger(max)||max<1)return false;
    const row=await db.prepare("SELECT count(*) AS n FROM ai_jobs WHERE user_id=? AND status='active'").bind(run.user_id).first();
    return Number.isSafeInteger(row?.n)&&row.n<=max;
  }
  if(!await withinJobLimit())return finish('skipped',null,'plan_job_limit');
  let dispatched = false;
  // Only a matching current lease and a still-authorized job can cross either
  // paid boundary. An uncertain dispatch is terminal, not retried.
  async function markDispatch(column) {
    if(jobLimit){
      const current=await jobLimit(run.user_id);
      const quota=await dailyLimit(run.user_id);
      if(!Number.isSafeInteger(current)||current<1||!Number.isSafeInteger(quota)||quota<1)throw Error('dispatch_not_authorized');
      const usage=await db.prepare("SELECT count(*) AS n FROM ai_job_runs WHERE user_id=? AND id<>? AND started_at>? AND status IN ('running','succeeded','failed') AND (error IS NULL OR error<>'quota_exceeded')").bind(run.user_id,runId,clock()-86400).first();
      if(!(usage?.n<quota)||!await withinJobLimit())throw Error('dispatch_not_authorized');
    }
    const u = await db.prepare(`UPDATE ai_job_runs SET ${column}=1
      WHERE id=? AND lease=? AND status='running' AND lease_until>? AND ${column}=0
      AND EXISTS(SELECT 1 FROM ai_jobs j WHERE j.id=ai_job_runs.job_id
        AND j.user_id=ai_job_runs.user_id AND j.prompt=?
        AND (j.status='active' OR (j.status='done' AND j.kind='once')))`)
      .bind(runId, lease, clock(), run.prompt).run();
    if (!u.meta.changes) throw Error('dispatch_not_authorized');
    dispatched = true;
  }
  // Set the durable marker before invoking the provider, not after its response.
  const beforeSearch = () => markDispatch('search_started');
  const beforeModel = () => markDispatch('model_started');
  let out;
  try {
    out = await execute({ runId, userId: run.user_id, prompt: run.prompt, beforeSearch, beforeModel });
  } catch (e) {
    if (e?.message === 'dispatch_not_authorized') return finish('skipped', null, 'dispatch_not_authorized');
    const retry = !dispatched && run.attempts < MAX_ATTEMPTS;
    const error = typeof e?.message === 'string' && /^[a-z_]{1,64}(?::[a-z_]{1,64})?$/.test(e.message) ? e.message : 'execution_failed';
    return finish(retry ? 'queued' : 'failed', null, error);
  }
  // Failure to save cannot requeue a paid dispatch.
  return finish('succeeded', out);
}
