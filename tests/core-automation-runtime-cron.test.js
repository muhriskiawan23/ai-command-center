import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTOMATION_REVIEW_CRON, maybeHandleAutomationScheduled } from '../src/core/automation-runtime.js';

const event = { cron: AUTOMATION_REVIEW_CRON };
test('dedicated automation cron is consumed without any work unless both flags are enabled', () => {
  for (const flags of [{}, { BOR_CORE_AUTOMATIONS_ENABLED: 'true' }, { BOR_CORE_AUTOMATION_TICK_ENABLED: 'true' }, { BOR_CORE_AUTOMATIONS_ENABLED: 'false', BOR_CORE_AUTOMATION_TICK_ENABLED: 'true' }]) {
    const env = { ...flags, get DB() { assert.fail('disabled cron must not access D1'); } };
    const ctx = { waitUntil() { assert.fail('disabled cron must not schedule work'); } };
    assert.equal(maybeHandleAutomationScheduled(event, env, ctx), true);
  }
});
test('other cron events retain existing fallback even when automation flags are enabled', () => {
  const env = { BOR_CORE_AUTOMATIONS_ENABLED: 'true', BOR_CORE_AUTOMATION_TICK_ENABLED: 'true', get DB() { assert.fail('unrelated cron must not access automation D1'); } };
  const ctx = { waitUntil() { assert.fail('unrelated cron must not schedule automation work'); } };
  for (const input of [undefined, {}, { cron: '0 * * * *' }]) {
    assert.equal(maybeHandleAutomationScheduled(input, env, ctx), false);
  }
});
test('enabled dedicated cron schedules exactly one checkpoint and never falls through', async () => {
  const pending = [];
  const env = { BOR_CORE_AUTOMATIONS_ENABLED: 'true', BOR_CORE_AUTOMATION_TICK_ENABLED: 'true' };
  assert.equal(maybeHandleAutomationScheduled(event, env, { waitUntil(promise) { pending.push(promise); } }), true);
  assert.equal(pending.length, 1);
  await assert.rejects(pending[0], /automation_tick_unavailable/);
});
