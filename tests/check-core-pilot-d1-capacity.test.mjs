import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkPilotD1Capacity } from '../scripts/check-core-pilot-d1-capacity.mjs';

const accountId = 'ab'.repeat(16);
const now = Date.parse('2026-12-05T12:00:00.000Z');

function evidence(databaseCount, observedAt = new Date(now).toISOString()) {
  return {
    dashboard: { accountId, observedAt, plan: 'workers-free', databaseCount, databaseLimit: 10 },
    inventory: { accountId, observedAt, complete: true, databaseCount },
  };
}

test('holds at or above capacity and reports only redacted totals', () => {
  for (const count of [10, 11]) {
    assert.deepEqual(checkPilotD1Capacity(evidence(count), accountId, now), {
      check: 'd1_database_slots', status: 'hold', reason: 'database_limit_reached',
      databaseCount: count, databaseLimit: 10, availableSlots: 0,
    });
  }
});

test('reports available slots only with fresh matching Free-plan evidence', () => {
  assert.deepEqual(checkPilotD1Capacity(evidence(9), accountId, now), {
    check: 'd1_database_slots', status: 'slot_available',
    databaseCount: 9, databaseLimit: 10, availableSlots: 1,
  });
});

test('holds for a missing expected account, a foreign account, and an unknown plan', () => {
  const input = evidence(9);
  assert.equal(checkPilotD1Capacity(input, undefined, now).reason, 'expected_account_missing');
  input.inventory.accountId = 'cd'.repeat(16);
  assert.equal(checkPilotD1Capacity(input, accountId, now).reason, 'account_unverified');
  input.inventory.accountId = accountId;
  input.dashboard.plan = 'standard';
  assert.equal(checkPilotD1Capacity(input, accountId, now).reason, 'free_plan_unverified');
});

test('rejects stale, future, and normalized invalid dates on either observation', () => {
  for (const source of ['dashboard', 'inventory']) {
    for (const observedAt of ['2026-12-05T11:54:59.999Z', '2026-12-05T12:00:00.001Z', '2026-11-31T00:00:00.000Z']) {
      const input = evidence(9);
      input[source].observedAt = observedAt;
      assert.equal(checkPilotD1Capacity(input, accountId, now).reason, 'observation_invalid_or_stale');
    }
  }
});

test('rejects incomplete, mismatched, or invalid inventory totals', () => {
  const input = evidence(9);
  for (const inventory of [{ complete: false }, { databaseCount: 8 }, { databaseCount: '9' }]) {
    const inconsistent = { ...input, inventory: { ...input.inventory, ...inventory } };
    assert.equal(checkPilotD1Capacity(inconsistent, accountId, now).reason, 'database_count_unverified');
  }
  input.dashboard.databaseLimit = 0;
  assert.equal(checkPilotD1Capacity(input, accountId, now).reason, 'database_count_unverified');
});

test('CLI reports a distinct exit status and keeps account identifiers out of output', t => {
  const script = fileURLToPath(new URL('../scripts/check-core-pilot-d1-capacity.mjs', import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), 'bor-d1-capacity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'snapshot.json');
  const env = { ...process.env, BOR_PILOT_ACCOUNT_ID: accountId };
  for (const [contents, exitCode, expected] of [
    [JSON.stringify(evidence(10, new Date().toISOString())), 1, 'database_limit_reached'],
    [JSON.stringify(evidence(9, new Date().toISOString())), 0, 'slot_available'],
    ['malformed', 1, 'evidence_unreadable'],
  ]) {
    writeFileSync(file, contents);
    const run = spawnSync(process.execPath, [script, file], { encoding: 'utf8', env });
    assert.equal(run.status, exitCode, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.reason ?? result.status, expected);
    assert.equal(run.stdout.includes(accountId), false);
  }
});

test('temporary eleventh slot remains conditional on fresh Free-plan evidence', () => {
  const granted = evidence(10);
  granted.dashboard.databaseLimit = 11;
  assert.deepEqual(checkPilotD1Capacity(granted, accountId, now), {
    check: 'd1_database_slots', status: 'slot_available',
    databaseCount: 10, databaseLimit: 11, availableSlots: 1,
  });
  for (const [mutate, reason] of [
    [x => { x.dashboard.databaseLimit = 10; }, 'database_limit_reached'],
    [x => { x.dashboard.plan = 'workers-paid'; }, 'free_plan_unverified'],
    [x => { x.inventory.databaseCount = 11; }, 'database_count_unverified'],
    [x => { x.inventory.complete = false; }, 'database_count_unverified'],
    [x => { x.dashboard.accountId = 'cd'.repeat(16); }, 'account_unverified'],
    [x => { x.dashboard.observedAt = new Date(now - 300001).toISOString(); }, 'observation_invalid_or_stale'],
    [x => { x.dashboard.databaseCount = x.inventory.databaseCount = 11; }, 'database_limit_reached'],
  ]) {
    const input = structuredClone(granted);
    mutate(input);
    const result = checkPilotD1Capacity(input, accountId, now);
    assert.equal(result.status, 'hold');
    assert.equal(result.reason, reason);
  }
});

test('freshness is independently bounded on both observations at the exact millisecond edge', () => {
  for (const source of ['dashboard', 'inventory']) {
    for (const [age, status] of [[-1, 'hold'], [0, 'slot_available'], [300000, 'slot_available'], [300001, 'hold']]) {
      const input = evidence(9);
      input[source].observedAt = new Date(now - age).toISOString();
      assert.equal(checkPilotD1Capacity(input, accountId, now).status, status);
    }
  }
});

test('malformed capacity evidence never produces a slot observation', () => {
  for (const bad of [null, undefined, [], {}, true, 10, '10']) {
    assert.equal(checkPilotD1Capacity(bad, accountId, now).status, 'hold');
  }
  for (const field of ['databaseCount', 'databaseLimit']) {
    for (const bad of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '11', null, true]) {
      const input = evidence(10);
      input.dashboard[field] = bad;
      assert.equal(checkPilotD1Capacity(input, accountId, now).status, 'hold');
    }
  }
});
