import { parseReminderCommand, nextReminderOccurrence } from './reminder-schedule.js';

export const PLAN_LIMITS = Object.freeze({
  owner_pilot: Object.freeze({ jobs: 1, runsPerDay: 1 }),
  registered_trial: Object.freeze({ jobs: 5, runsPerDay: 5 }),
  basic: Object.freeze({ jobs: 5, runsPerDay: 5 }),
  pro: Object.freeze({ jobs: 10, runsPerDay: 10 }),
});
const NO_PLAN = Object.freeze({ jobs: 0, runsPerDay: 0 });
export const planLimits = plan => (Object.hasOwn(PLAN_LIMITS, plan) ? PLAN_LIMITS[plan] : NO_PLAN);

// Detik epoch. null = tidak ada jadwal berikutnya.
export function nextRun(scheduleJson, afterSeconds) {
  const ms = nextReminderOccurrence(JSON.parse(scheduleJson), afterSeconds * 1000);
  return ms === null ? null : Math.floor(ms / 1000);
}

// Hanya permintaan eksplisit; obrolan biasa tidak boleh jadi jadwal.
export function parseAutomationCommand(message, { timezone, nowMs }) {
  if (typeof message !== 'string' || message.length > 2000) return null;
  const text = message.trim();
  const head = /^(?:tolong\s+)?(?:jadwalkan|otomatiskan|buat(?:kan)?\s+automation)\b[\s,:-]*/i.exec(text);
  if (!head && !/^setiap\s/i.test(text)) return null;
  const parsed = parseReminderCommand('ingatkan saya ' + text.slice(head?.[0].length ?? 0), { timezone, nowMs });
  if (!parsed || parsed.kind === 'clarify') return parsed;
  const prompt = parsed.note.replace(/^[\s,;:.-]+/, '');
  if (!prompt) return { kind: 'clarify', reason: 'task_text_required' };
  return { kind: 'automation_proposal', prompt, schedule: parsed.schedule, nextDue: parsed.nextDue, requiresConfirmation: true };
}
