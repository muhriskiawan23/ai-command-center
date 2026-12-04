// Offline comparison of a trusted, redacted live settings inventory against
// the canonical no-spend staging generator. No network or deployment.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { prepareV3AppStagingConfig } from './prepare-v3-app-staging.mjs';

export function validateV3StagingInventory(snapshot, source) {
  const cfg = prepareV3AppStagingConfig(source);
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return ['invalid inventory'];
  if (snapshot.worker !== cfg.name) errors.push('wrong worker');
  if (snapshot.ingressEnabled !== false || snapshot.previewsEnabled !== false ||
      snapshot.routeCount !== 0 || snapshot.customDomainCount !== 0 || snapshot.scheduledTriggerCount !== 0)
    errors.push('ingress or schedule isolation not proven');
  if (snapshot.productionDbId !== source.d1_databases[0].database_id ||
      snapshot.stagingDbId !== cfg.d1_databases[0].database_id)
    errors.push('database identity not proven');
  if (!Array.isArray(snapshot.bindings)) return [...errors, 'missing bindings'];
  const expected = new Map([
    ['DB', 'd1'], ['ASSETS', 'assets'], ['CHAT_LIMITER', 'ratelimit'],
    ['USAGE_SALT', 'secret_text'], ['BOR_GUEST_SESSION_SECRET', 'secret_text'],
    ...Object.keys(cfg.vars).map(name => [name, 'plain_text'])
  ]);
  const seen = new Map();
  for (const b of snapshot.bindings) {
    if (!b || typeof b.name !== 'string' || typeof b.type !== 'string') { errors.push('invalid binding'); continue; }
    if (seen.has(b.name)) errors.push('duplicate binding');
    seen.set(b.name, b);
    if (!expected.has(b.name) || expected.get(b.name) !== b.type) errors.push('unexpected binding or type');
    if (b.type === 'secret_text' && Object.keys(b).some(key => key !== 'name' && key !== 'type'))
      errors.push('secret record must contain name and type only');
  }
  for (const [name, type] of expected) if (seen.get(name)?.type !== type) errors.push('missing or invalid ' + name);
  for (const [name, value] of Object.entries(cfg.vars)) if (seen.get(name)?.text !== value) errors.push('configuration mismatch ' + name);
  if (seen.get('DB')?.id !== cfg.d1_databases[0].database_id) errors.push('unexpected D1 binding');
  const limiter = seen.get('CHAT_LIMITER'), expectedLimiter = cfg.ratelimits[0];
  if (limiter?.namespace_id !== expectedLimiter.namespace_id || limiter.simple?.limit !== expectedLimiter.simple.limit ||
      limiter.simple?.period !== expectedLimiter.simple.period) errors.push('rate limit isolation not proven');
  return [...new Set(errors)];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    if (process.argv.length !== 3) throw Error('inventory file required');
    const source = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
    const snapshot = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const errors = validateV3StagingInventory(snapshot, source);
    if (errors.length) { for (const error of errors) console.error(error); process.exitCode = 1; }
    else console.log('PASS: supplied staging inventory matches no-spend configuration; no live runtime or release verified.');
  } catch { console.error('FAIL: unable to validate redacted staging inventory'); process.exitCode = 1; }
}
