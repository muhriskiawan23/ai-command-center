import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const maximumAgeMs = 5 * 60 * 1000;
const accountIdPattern = /^[a-f0-9]{32}$/;
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const hold = reason => ({ check: 'd1_database_slots', status: 'hold', reason });

export function checkPilotD1Capacity(evidence, expectedAccountId, now = Date.now()) {
  if (typeof expectedAccountId !== 'string' || !accountIdPattern.test(expectedAccountId)) {
    return hold('expected_account_missing');
  }
  const { dashboard, inventory } = evidence ?? {};
  if (dashboard?.accountId !== expectedAccountId || inventory?.accountId !== expectedAccountId) {
    return hold('account_unverified');
  }
  for (const { observedAt } of [dashboard, inventory]) {
    const timestamp = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
    if (!Number.isFinite(timestamp) || !utcTimestampPattern.test(observedAt) ||
        new Date(timestamp).toISOString() !== observedAt || !Number.isSafeInteger(now) ||
        timestamp > now || now - timestamp > maximumAgeMs) {
      return hold('observation_invalid_or_stale');
    }
  }
  if (dashboard.plan !== 'workers-free') return hold('free_plan_unverified');
  const { databaseCount, databaseLimit } = dashboard;
  if (!Number.isSafeInteger(databaseLimit) || databaseLimit < 1 ||
      !Number.isSafeInteger(databaseCount) || databaseCount < 0 ||
      inventory.complete !== true || !Number.isSafeInteger(inventory.databaseCount) ||
      inventory.databaseCount !== databaseCount) {
    return hold('database_count_unverified');
  }

  const availableSlots = Math.max(0, databaseLimit - databaseCount);
  return {
    ...(availableSlots === 0 ? hold('database_limit_reached') : {
      check: 'd1_database_slots', status: 'slot_available',
    }),
    databaseCount,
    databaseLimit,
    availableSlots,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let result;
  try {
    const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    result = checkPilotD1Capacity(input, process.env.BOR_PILOT_ACCOUNT_ID);
  } catch {
    result = hold('evidence_unreadable');
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'slot_available' ? 0 : 1;
}
