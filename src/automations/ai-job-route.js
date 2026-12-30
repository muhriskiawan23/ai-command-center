// Adapter HTTP, mati kecuali BOR_AI_JOBS_API_ENABLED=true.
import { normalizeReminderSchedule, nextReminderOccurrence } from './reminder-schedule.js';
import { parseAutomationCommand, planLimits, nextRun } from './ai-job-schedule.js';

const TTL = 5 * 60 * 1000, DOMAIN = 'bor:ai-job-proposal:v1:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const err = (code, status) => json({ error: code }, status);

async function sign(secret, owner, sessionHash, payload) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(JSON.stringify([DOMAIN, owner, sessionHash, payload]))))].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function openProposal(secret, owner, sessionHash, token, now) {
  if (typeof token !== 'string' || token.length > 16000) return null;
  const at = token.lastIndexOf('.'), payload = token.slice(0, at), given = token.slice(at + 1);
  if (at < 1 || !/^[a-f0-9]{64}$/.test(given)) return null;
  const want = await sign(secret, owner, sessionHash, payload);
  let diff = given.length ^ want.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  if (diff) return null;
  try {
    const record = JSON.parse(payload);
    return UUID.test(record?.id || '') && typeof record.prompt === 'string' && record.prompt.trim() && record.prompt.length <= 500 &&
      Number.isSafeInteger(record.expires) && now < record.expires && Number.isSafeInteger(record.nextDue) ? record : null;
  } catch { return null; }
}

export async function handleAiJobRoute(request, env, { getSession, activeSessionHash, readJsonRequest, sameOrigin, resolvePlan, allowOwner = () => true, now = Date.now }) {
  const url = new URL(request.url), path = url.pathname;
  if (path !== '/api/automations' && !path.startsWith('/api/automations/')) return null;
  if (env.BOR_AI_JOBS_API_ENABLED !== 'true') return err('automations_disabled', 404);
  const action = path.slice('/api/automations'.length + 1);
  const method = ['', 'runs'].includes(action) ? 'GET' : ['preview', 'confirm', 'pause', 'resume', 'cancel'].includes(action) ? 'POST' : null;
  if (!method) return err('not_found', 404);
  if (request.method !== method) return err('method_not_allowed', 405);
  const trustedRead = method === 'GET' && !request.headers.has('Origin') && request.headers.get('Sec-Fetch-Site') === 'same-origin';
  if (!sameOrigin(request) && !trustedRead) return err('origin_invalid', 403);
  const user = await getSession(request, env);
  if (!user?.id) return err('auth_required', 401);
  if (!allowOwner(user.id)) return err('automations_disabled',404);
  const owner = user.id, hash = await activeSessionHash(request, env, owner);
  if (!/^[a-f0-9]{64}$/i.test(hash || '')) return err('auth_required', 401);
  if (!(await env.CHAT_LIMITER?.limit({ key: 'ai-jobs:' + owner }))?.success) return err('rate_limited', 429);
  const db = env.DB;
  if (!db?.prepare || typeof resolvePlan !== 'function') return err('automations_unavailable', 503);
  const secret = env.BOR_AI_JOBS_PROPOSAL_SECRET;
  if (['preview', 'confirm'].includes(action) && (typeof secret !== 'string' || secret.length < 32)) return err('automations_unavailable', 503);

  if (action === '') {
    const { results } = await db.prepare("SELECT id,prompt,status,schedule_json,next_run_at,(SELECT r.status FROM ai_job_runs r WHERE r.job_id=ai_jobs.id AND r.user_id=ai_jobs.user_id ORDER BY r.due_at DESC LIMIT 1) AS latest_status FROM ai_jobs WHERE user_id=? ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, next_run_at LIMIT 50").bind(owner).all();
    let limits = planLimits(null);
    try { limits = planLimits(await resolvePlan(owner,env)); } catch {}
    return json({ automations: results, limits });
  }
  if (action === 'runs') {
    const { results } = await db.prepare('SELECT id,due_at,status,result,error FROM ai_job_runs WHERE user_id=? AND job_id=? ORDER BY due_at DESC LIMIT 20').bind(owner, url.searchParams.get('jobId') || '').all();
    return json({ runs: results });
  }
  const parsed = await readJsonRequest(request, 16 * 1024);
  if (parsed?.error) return parsed.error;
  const body = parsed?.body || {};
  // Session bisa dicabut saat body dibaca.
  if (await activeSessionHash(request, env, owner) !== hash) return err('auth_required', 401);

  if (action === 'preview') {
    if (!UUID.test(body.requestId || '')) return err('invalid_request', 400);
    const proposal = parseAutomationCommand(body.message, { timezone: body.timezone, nowMs: now() });
    if (!proposal) return err('not_automation_command', 400);
    if (proposal.kind === 'clarify') return json(proposal);
    let edit = null;
    if (body.editId !== undefined) {
      if (!UUID.test(body.editId || '')) return err('invalid_request',400);
      edit = await db.prepare("SELECT id,prompt,schedule_json,next_run_at FROM ai_jobs WHERE id=? AND user_id=? AND status='paused'").bind(body.editId,owner).first();
      if (!edit) return err('automation_state_changed',409);
    }
    const payload = JSON.stringify({ edit, id: body.requestId.toLowerCase(), prompt: proposal.prompt, schedule: proposal.schedule, nextDue: proposal.nextDue, expires: now() + TTL });
    return json({ ...proposal, proposal: payload + '.' + await sign(secret, owner, hash, payload) });
  }
  if (action === 'confirm') {
    if (body.confirm !== true) return err('confirmation_required', 400);
    const r = await openProposal(secret, owner, hash, body.proposal, now());
    if (!r) return err('proposal_invalid_or_expired', 409);
    let schedule;
    try { schedule = normalizeReminderSchedule(r.schedule);
      if (nextReminderOccurrence(schedule, now()) !== r.nextDue) return err('proposal_invalid_or_expired', 409);
    } catch { return err('proposal_invalid_or_expired', 409); }
    if (r.edit) {
      let limits;
      try { limits=planLimits(await resolvePlan(owner,env)); } catch { return err('plan_unavailable',503); }
      if (!limits.jobs) return err('plan_not_eligible',403);
      if (await activeSessionHash(request,env,owner)!==hash) return err('auth_required',401);
      const changed=await db.prepare(`UPDATE ai_jobs SET prompt=?,kind=?,schedule_json=?,next_run_at=?
        WHERE id=? AND user_id=? AND status='paused' AND prompt=? AND schedule_json IS ? AND next_run_at IS ?
        AND NOT EXISTS(SELECT 1 FROM ai_job_runs WHERE job_id=ai_jobs.id AND status IN ('queued','running'))`)
        .bind(r.prompt,schedule.frequency==='once'?'once':'daily',JSON.stringify(schedule),Math.floor(r.nextDue/1000),
          r.edit.id,owner,r.edit.prompt,r.edit.schedule_json,r.edit.next_run_at).run();
      return changed.meta.changes ? json({automation:{id:r.edit.id,status:'paused'}}) : err('automation_state_changed',409);
    }
    const existing = () => db.prepare('SELECT id,status FROM ai_jobs WHERE id=? AND user_id=?').bind(r.id, owner).first();
    if (await existing()) return json({ automation: await existing() });
    let jobs;
    try { ({ jobs } = planLimits(await resolvePlan(owner, env))); } catch { return err('plan_unavailable', 503); }
    if (!jobs) return err('plan_not_eligible', 403);
    if (await activeSessionHash(request, env, owner) !== hash) return err('auth_required', 401);
    // Hitung dan insert dalam satu statement supaya limit tidak bisa dibalap.
    await db.prepare(`INSERT OR IGNORE INTO ai_jobs(id,user_id,prompt,kind,next_run_at,schedule_json)
      SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM ai_jobs WHERE user_id=? AND status IN ('active','paused'))<?`)
      .bind(r.id, owner, r.prompt, schedule.frequency === 'once' ? 'once' : 'daily', Math.floor(r.nextDue / 1000), JSON.stringify(schedule), owner, jobs).run();
    const created = await existing();
    return created ? json({ automation: created }, 201) : err('plan_job_limit', 403);
  }
  const job = await db.prepare('SELECT * FROM ai_jobs WHERE id=? AND user_id=?').bind(body.id || '', owner).first();
  if (!job) return err('automation_not_found', 404);
  const [from, to] = { pause: [['active'], 'paused'], resume: [['paused'], 'active'], cancel: [['active', 'paused'], 'cancelled'] }[action];
  if (!from.includes(job.status)) return err('automation_state_changed', 409);
  // Resume menghitung dari sekarang: jadwal yang terlewat tidak dikejar.
  let next = job.next_run_at, resumeLimit = 0;
  if (action === 'resume') {
    let plan; try { plan = planLimits(await resolvePlan(owner, env)); } catch { return err('plan_unavailable', 503); }
    if (!plan.jobs) return err('plan_not_eligible', 403);
    resumeLimit = plan.jobs;
    try { next = nextRun(job.schedule_json, Math.floor(now() / 1000)); } catch { return err('invalid_schedule', 409); }
  }
  if (await activeSessionHash(request, env, owner) !== hash) return err('auth_required', 401);
  if (action === 'resume' && next === null) return err('no_future_occurrence', 409);
  const u = action === 'resume'
    ? await db.prepare(`UPDATE ai_jobs SET status=?,next_run_at=? WHERE id=? AND user_id=? AND status=?
      AND (SELECT count(*) FROM ai_jobs WHERE user_id=? AND status='active')<?`)
      .bind(to,next,job.id,owner,job.status,owner,resumeLimit).run()
    : await db.prepare('UPDATE ai_jobs SET status=?, next_run_at=? WHERE id=? AND user_id=? AND status=?').bind(to,next,job.id,owner,job.status).run();
  if(action==='resume'&&!u.meta.changes){
    const current=await db.prepare('SELECT status FROM ai_jobs WHERE id=? AND user_id=?').bind(job.id,owner).first();
    if(current?.status==='paused')return err('plan_job_limit',403);
  }
  return u.meta.changes ? json({ automation: { id: job.id, status: to } }) : err('automation_state_changed', 409);
}
