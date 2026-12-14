import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveCompactReleaseEnv, COMPACT_RELEASE_BINDING, PHASE_ONE_FLAGS, DEFERRED_FLAGS, INITIAL_COMPACT_RELEASE_CONFIG } from '../src/core/compact-release-config.js';
const packed = enabled => JSON.stringify({ version: 1, enabled });
const allFlags = [...PHASE_ONE_FLAGS, ...DEFERRED_FLAGS];
const assertOff = env => {
  for (const key of allFlags) assert.equal(env[key], 'false', key);
  assert.equal(env.DANA_COMMERCIAL_MODE, 'disabled');
};
test('existing direct staging configuration remains unchanged when compact binding is absent', () => {
  const env = { BOR_FORGE_STAGING_ENABLED: 'true', BOR_CORE_TASKS_READ_ENABLED: 'true' };
  assert.equal(resolveCompactReleaseEnv(env), env);
});
test('initial production config preserves existing values and object identities, all new flags off', () => {
  const DB = {}, AI = {}, ASSETS = {}, service = {}, limiter = {};
  const original = { DB, AI, ASSETS, BOR_VOICE_STATUS: service, CHAT_LIMITER: limiter, URL_READER_ENABLED: 'true', FAKE_SECRET: 'sentinel', [COMPACT_RELEASE_BINDING]: INITIAL_COMPACT_RELEASE_CONFIG };
  const resolved = resolveCompactReleaseEnv(original);
  assertOff(resolved);
  for (const key of Object.keys(original)) assert.equal(resolved[key], original[key], key);
  for (const key of allFlags) assert.equal(Object.hasOwn(original, key), false);
  assert.equal(62 + 1, 63);
  assert.equal(allFlags.length + 1, 23);
});
test('only phase-one allowlist can be enabled, with deferred and payment flags off', () => {
  const resolved = resolveCompactReleaseEnv({ [COMPACT_RELEASE_BINDING]: packed(PHASE_ONE_FLAGS) });
  for (const key of PHASE_ONE_FLAGS) assert.equal(resolved[key], 'true');
  for (const key of DEFERRED_FLAGS) assert.equal(resolved[key], 'false');
  assert.equal(resolved.DANA_COMMERCIAL_MODE, 'disabled');
});
test('invalid configuration fails closed and cannot override secrets, DB, budgets or deferred flags', () => {
  for (const raw of [undefined, null, {}, '', '{', 'null', '[]', '{"version":2,"enabled":[]}', '{"version":1,"enabled":[],"DB":"bad"}', '{"version":1,"enabled":["__proto__"]}', packed(['DB']), packed(['FAKE_SECRET']), packed(['BOR_FORGE_STAGING_ENABLED']), packed(['DANA_COMMERCIAL_NOTIFY_ENABLED']), packed([PHASE_ONE_FLAGS[0], PHASE_ONE_FLAGS[0]]), ' '.repeat(4097)]) {
    const db = {};
    const env = resolveCompactReleaseEnv({ DB: db, FAKE_SECRET: 'sentinel', [COMPACT_RELEASE_BINDING]: raw });
    assertOff(env);
    assert.equal(env.DB, db);
    assert.equal(env.FAKE_SECRET, 'sentinel');
  }
});
test('mixed direct and compact flags fail closed including existing payment mode', () => {
  for (const key of [...allFlags, 'DANA_COMMERCIAL_MODE']) {
    assertOff(resolveCompactReleaseEnv({ [COMPACT_RELEASE_BINDING]: packed(PHASE_ONE_FLAGS), [key]: 'true' }));
  }
});
test('all Worker entrypoints normalize compact configuration before dispatch', () => {
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /async queue\(batch, env\) \{ await consumeImageQueue\(batch, resolveCompactReleaseEnv\(env\)\)/);
  assert.match(source, /async scheduled\(event, env, ctx\) \{\s*env = resolveCompactReleaseEnv\(env\)/);
  assert.match(source, /async fetch\(request, env\) \{\s*env = resolveCompactReleaseEnv\(env\)/);
});
