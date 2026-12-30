import { createAiJobsTursoDB, AI_JOBS_TURSO_URL } from './ai-jobs-turso-adapter.mjs';
import { runAiJobs, PILOT_JOB_ID, PILOT_USER_ID } from '../../src/automations/ai-job-runtime.js';

// One authenticated control-plane-created Workflow instance, not a public endpoint.
// Both the data and durable dispatch markers remain in the isolated Turso DB.
function isolated(env) {
  return env.BOR_AI_JOBS_ENABLED === 'true' &&
    env.BOR_AI_JOBS_RUNTIME_MODE === 'isolated_pilot_v1' &&
    env.BOR_AI_JOBS_STORAGE === 'isolated_turso_v1' &&
    env.BOR_AI_JOBS_TURSO_URL === AI_JOBS_TURSO_URL &&
    !env.DB && !env.BOR_CORE_RELEASE_CONFIG &&
    env.BOR_AI_JOBS_DAILY_LIMIT === '1';
}
export async function runWorkflowPilot(event, step, env, {
  clock = Date.now, dbFactory = createAiJobsTursoDB, execute = runAiJobs
} = {}) {
  let payload = event?.payload;
  if (typeof payload === 'string' && payload.length <= 512) {
    try { payload = JSON.parse(payload); } catch { throw Error('workflow_pilot_not_authorized'); }
  }
  const { pilot, runAt, expiresAt } = payload ?? {};
  const now = clock();
  if (!isolated(env) || pilot !== PILOT_JOB_ID ||
      !Number.isSafeInteger(runAt) || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now || expiresAt - runAt > 600_000 ||
      runAt > expiresAt || runAt > now + 120_000 || now - runAt > 600_000) {
    throw Error('workflow_pilot_not_authorized');
  }
  // Workflow sleep is durable; restarting the Worker does not require an app prompt.
  await step.sleepUntil('wait_for_due_time', new Date(runAt));
  return step.do('run_isolated_ai_job', {
    retries: { limit: 0, delay: '1 second' }, timeout: '3 minutes'
  }, async () => {
    if (!isolated(env) || clock() < runAt || clock() >= expiresAt) throw Error('workflow_pilot_expired');
    const DB = dbFactory({ url: env.BOR_AI_JOBS_TURSO_URL, token: env.BOR_AI_JOBS_TURSO_TOKEN });
    await execute({ ...env, DB }, Math.floor(clock() / 1000));
    const rows = await DB.prepare('SELECT status, attempts, search_started, model_started, result FROM ai_job_runs WHERE job_id=? AND user_id=?').bind(PILOT_JOB_ID, PILOT_USER_ID).all();
    const r = rows.results?.[0];
    if (rows.results?.length !== 1 || r?.status !== 'succeeded' ||
        r.attempts !== 1 || r.search_started !== 1 || r.model_started !== 1 ||
        typeof r.result !== 'string' || !r.result.trim()) throw Error('workflow_pilot_result_unverified');
    return { status: 'succeeded', runs: 1, attempts: 1, searchStarted: true, modelStarted: true };
  });
}
