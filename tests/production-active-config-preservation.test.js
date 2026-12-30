import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isModernCompactBaseline,
  buildActiveProductionWranglerConfig,
  assertActiveSnapshotRoutineParity,
  activeCronSchedules,
  assertActiveCronParity
} from '../scripts/build-active-production-config.mjs';

const ACTIVE_ID = '32cc771f-3e48-48bf-8eb5-228ee4952631';
const CANDIDATE_ID = '44444444-3e48-48bf-8eb5-228ee4952631';
const SOURCE = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const WORKFLOW = readFileSync(new URL('../.github/workflows/bor-ai-deploy.yml', import.meta.url), 'utf8');

const V757_SECRETS = [
  'BOR_ACCOUNT_RECOVERY_KEY', 'BOR_GUEST_SESSION_SECRET', 'BOR_IMAGE_OPENAI_API_KEY',
  'BOR_OPENAI_AGENTS_API_KEY', 'BOR_TEXT_BACKUP_API_KEY', 'BOR_VOICE_OPENAI_API_KEY',
  'BOR_WEB_SEARCH_OPENAI_KEY', 'EGRESS_PROXY_TOKEN', 'EXA_API_KEY', 'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_REDIRECT_URI', 'GITHUB_TOKEN_ENCRYPTION_KEY',
  'GOOGLE_CLIENT_ID', 'TAVILY_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'
];

function make62BindingSnapshot({ readerEnabled = 'true', textCap = '0.10', previewsEnabled = false } = {}) {
  const vars = {
    BOR_ACCOUNT_RECOVERY_ENABLED: 'false',
    BOR_CORE_CLEANUP_SCHEMA_READY: 'memory-studio-v1',
    BOR_CORE_RELEASE_CONFIG: '{"version":1,"enabled":["BOR_CORE_TASKS_READ_ENABLED","BOR_CORE_AUTOMATIONS_ENABLED","BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED"]}',
    BOR_EXA_SEARCH_ENABLED: 'true',
    BOR_FEEDBACK_REPORT_OWNER_ID: 'synthetic-owner-id',
    BOR_FREE_FEATURE_ISOLATION: 'true',
    BOR_FREE_QUOTA_PROFILE: 'free-quota-v1',
    BOR_GITHUB_CHAT_TOOLS_ENABLED: 'true',
    BOR_GPT_OSS_DAILY_USD_LIMIT: '0.25',
    BOR_GPT_OSS_ENABLED: 'false',
    BOR_IMAGES_ENABLED: 'false',
    BOR_LUNA_BROWSER_STREAM_ENABLED: 'true',
    BOR_LUNA_PROVIDER_STREAM_ENABLED: 'true',
    BOR_PLUGIN_TOOL_DAILY_USD_LIMIT: '0.10',
    BOR_SEPARATE_ATTACHMENT_QUOTA: 'true',
    BOR_SEPARATE_MULTI_AGENT_QUOTA: 'true',
    BOR_SEPARATE_WEB_SEARCH_QUOTA: 'true',
    BOR_SIGNED_GUEST_ENABLED: 'true',
    BOR_TEXT_AI_DAILY_USD_LIMIT: textCap,
    BOR_TEXT_BACKUP_DAILY_USD_LIMIT: textCap,
    BOR_TEXT_BACKUP_ENABLED: 'true',
    BOR_TEXT_LUNA_PRIMARY: 'true',
    BOR_TIERED_SEARCH_ENABLED: 'true',
    BOR_VISION_ENABLED: 'true',
    BOR_VOICE_ENABLED: 'false',
    BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED: 'false',
    BOR_WEB_SEARCH_KILL_SWITCH: 'false',
    BOR_WEB_SEARCH_MODE: 'tiered',
    BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD: '10000',
    BOR_WEB_SEARCH_OPENAI_MODEL: 'gpt-4o-mini-search-preview',
    BOR_WEB_SEARCH_PILOT_USER_IDS: 'synthetic-owner-id',
    SEARCH_DAILY_ATTEMPT_LIMIT_EXA: '30',
    SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY: '12',
    SEARCH_PROVIDER: 'tavily',
    SEARCH_SHARED_BUDGET_ENABLED: 'true',
    TAVILY_EXTRACT_DAILY_URL_LIMIT: readerEnabled === 'true' ? '8' : '0',
    URL_READER_ENABLED: readerEnabled,
    URL_READER_PROVIDER: 'tavily'
  };
  const bindings = [
    { name: 'AI', type: 'ai', project: '<catalog>' },
    { name: 'ASSETS', type: 'assets' },
    { name: 'BOR_VOICE_STATUS', type: 'service', service: 'bor-ai-voice-staging', environment: 'production' },
    { name: 'CHAT_LIMITER', type: 'ratelimit', namespace_id: '947231001', simple: { limit: 20, period: 60 } },
    { name: 'DB', type: 'd1', database_id: 'd71231a9-9a04-471c-b904-d1bc843940aa', id: 'd71231a9-9a04-471c-b904-d1bc843940aa' },
    { name: 'IMAGE_FILES', type: 'r2_bucket', bucket_name: 'bor-ai-images' },
    { name: 'IMAGE_QUEUE', type: 'queue', queue_name: 'bor-ai-image-jobs' },
    ...Object.entries(vars).map(([name, text]) => ({ name, type: 'plain_text', text })),
    ...V757_SECRETS.map((name) => ({ name, type: 'secret_text' }))
  ];
  return {
    deployment: { versions: [{ version_id: ACTIVE_ID, percentage: 100 }] },
    subdomain: { enabled: true, previews_enabled: previewsEnabled },
    schedules: { schedules: [{ cron: "17 * * * *" }] },
    version: {
      id: ACTIVE_ID,
      number: 757,
      resources: {
        bindings,
        script_runtime: {
          compatibility_date: '2026-10-28',
          compatibility_flags: ['enable_request_signal', 'fetch_redirect_error'],
          usage_model: 'standard',
          assets: {
            base_path: '/',
            html_handling: 'auto-trailing-slash',
            not_found_handling: 'none',
            raw_run_worker_first: ['/', '/index.html'],
            serve_directly: true
          }
        }
      }
    }
  };
}

test('preserves all 62 active v757 bindings without leaking legacy wrangler.jsonc quotas', () => {
  const snapshot = make62BindingSnapshot({ readerEnabled: 'true', previewsEnabled: false });
  assert.equal(snapshot.version.resources.bindings.length, 62);
  assert.equal(isModernCompactBaseline(snapshot.version.resources.bindings), true);

  const built = buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true });
  assert.equal(built.bindingCount, 62);
  assert.equal(built.readerEnabled, true);
  assert.equal(built.urlBudget, 8);
  assert.equal(built.previewsEnabled, false);
  assert.equal(built.config.workers_dev, true);
  assert.equal(built.config.preview_urls, false);
  assert.equal(built.config.keep_vars, true);
  assert.deepEqual(built.config.triggers, { crons: ["17 * * * *"] });
  assert.equal(Object.keys(built.config.vars).length, 39);
  assert.equal(built.config.vars.BOR_REQUIRE_USAGE_BINDINGS, 'true');
  assert.deepEqual(built.config.secrets.required, [...V757_SECRETS].sort());
  assert.deepEqual(built.config.r2_buckets, [{ binding: 'IMAGE_FILES', bucket_name: 'bor-ai-images' }]);
  assert.deepEqual(built.config.queues, { producers: [{ binding: 'IMAGE_QUEUE', queue: 'bor-ai-image-jobs' }] });
  assert.equal('VISION_DAILY_LIMIT_USER' in built.config.vars, false);
  assert.equal(built.config.vars.BOR_FREE_QUOTA_PROFILE, 'free-quota-v1');
  assert.equal(built.config.vars.BOR_CORE_CLEANUP_SCHEMA_READY, 'memory-studio-v1');
  assert.doesNotMatch(JSON.stringify(built.config), /private-secret/);
});

test('preserves all 62 bindings when active URL Reader is already OFF', () => {
  const snapshot = make62BindingSnapshot({ readerEnabled: 'false', previewsEnabled: true });
  const built = buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: false });
  assert.equal(built.bindingCount, 62);
  assert.equal(built.readerEnabled, false);
  assert.equal(built.urlBudget, 0);
  assert.equal(built.previewsEnabled, true);
  assert.equal(built.config.preview_urls, true);
  assert.equal(built.config.vars.URL_READER_ENABLED, 'false');
});

test('fails closed on missing reader approval, conflicting quota profile, paid images, or unknown binding', () => {
  assert.throws(
    () => buildActiveProductionWranglerConfig(SOURCE, make62BindingSnapshot({ readerEnabled: 'true' }), { preserveReader: false }),
    /disable currently active URL Reader/
  );
  const badQuota = make62BindingSnapshot();
  badQuota.version.resources.bindings.push({ name: 'VISION_DAILY_LIMIT_USER', type: 'plain_text', text: '8' });
  assert.throws(
    () => buildActiveProductionWranglerConfig(SOURCE, badQuota, { preserveReader: true }),
    /free_quota_profile_invalid/
  );
  const badImages = make62BindingSnapshot();
  badImages.version.resources.bindings.find((b) => b.name === 'BOR_IMAGES_ENABLED').text = 'true';
  assert.throws(
    () => buildActiveProductionWranglerConfig(SOURCE, badImages, { preserveReader: true }),
    /image flag must be false or a capped daily-budget/
  );
  // The capped daily-budget configuration is preserved; an oversized cap is not.
  const daily = make62BindingSnapshot();
  const set = (name, text, type = 'plain_text') => {
    const list = daily.version.resources.bindings;
    const found = list.find((b) => b.name === name);
    if (found) Object.assign(found, { text });
    else list.push({ name, type, ...(type === 'plain_text' ? { text } : {}) });
  };
  set('BOR_IMAGES_ENABLED', 'true');
  set('OPENAI_IMAGE_MODEL', 'gpt-image-2');
  set('BOR_PAID_DAILY_USD_LIMIT', '5');
  set('BOR_IMAGE_OPENAI_API_KEY', undefined, 'secret_text');
  const list = daily.version.resources.bindings;
  if (!list.some((b) => b.type === 'r2_bucket')) list.push({ name: 'IMAGE_FILES', type: 'r2_bucket', bucket_name: 'test-images' });
  if (!list.some((b) => b.type === 'queue')) list.push({ name: 'IMAGE_QUEUE', type: 'queue', queue_name: 'test-queue' });
  const built = buildActiveProductionWranglerConfig(SOURCE, daily, { preserveReader: true });
  assert.equal(built.config.vars.BOR_IMAGES_ENABLED, 'true');
  set('BOR_PAID_DAILY_USD_LIMIT', '50');
  assert.throws(
    () => buildActiveProductionWranglerConfig(SOURCE, daily, { preserveReader: true }),
    /image flag must be false/
  );
  const unknownBinding = make62BindingSnapshot();
  unknownBinding.version.resources.bindings.push({ name: 'UNREVIEWED_KV', type: 'kv_namespace' });
  assert.throws(
    () => buildActiveProductionWranglerConfig(SOURCE, unknownBinding, { preserveReader: true }),
    /Unsupported active binding/
  );
});

test('supports reviewed text budget transitions and rejects hidden drift in parity verification', () => {
  const activeSnap = make62BindingSnapshot({ textCap: '0.10' });
  const built = buildActiveProductionWranglerConfig(SOURCE, activeSnap, { preserveReader: true, budgetAction: 'increase_015' });
  assert.equal(built.reviewedTextBudget, '0.15');
  assert.equal(built.config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT, '0.15');
  assert.equal(built.config.vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT, '0.15');

  const candidateSnap = make62BindingSnapshot({ textCap: '0.15' });
  candidateSnap.version.id = CANDIDATE_ID;
  const res = assertActiveSnapshotRoutineParity(activeSnap.version, candidateSnap.version, { budgetAction: 'increase_015' });
  assert.equal(res.bindingCount, 62);

  const drifted = structuredClone(candidateSnap.version);
  drifted.resources.bindings.find((b) => b.name === 'BOR_CORE_RELEASE_CONFIG').text = '{}';
  assert.throws(
    () => assertActiveSnapshotRoutineParity(activeSnap.version, drifted, { budgetAction: 'increase_015' }),
    /parity failed/
  );

  const runtimeDrifted = structuredClone(candidateSnap.version);
  runtimeDrifted.resources.script_runtime.assets.serve_directly = false;
  assert.throws(
    () => assertActiveSnapshotRoutineParity(activeSnap.version, runtimeDrifted, { budgetAction: 'increase_015' }),
    /script_runtime parity failed/
  );
});

test('bor-ai-deploy.yml wires active-snapshot preservation with --strict --keep-vars before promotion', () => {
  assert.match(WORKFLOW, /buildActiveProductionWranglerConfig/);
  assert.match(WORKFLOW, /assertActiveSnapshotRoutineParity/);
  assert.match(WORKFLOW, /--strict --keep-vars/);
  assert.match(WORKFLOW, /BOR_CANDIDATE_PREVIEWS_ENABLED/);
  assert.ok(WORKFLOW.indexOf('buildActiveProductionWranglerConfig') < WORKFLOW.indexOf('wrangler versions upload'));
  assert.ok(WORKFLOW.indexOf('assertActiveSnapshotRoutineParity') < WORKFLOW.indexOf('wrangler versions deploy'));
});

test('Wrangler bundles generated active 62-binding config without credentials or upload', { skip: process.env.BOR_ACTIVE_PRESERVE_DRY_RUN !== '1', timeout: 180000 }, async () => {
  const { writeFileSync, mkdtempSync, rmSync, unlinkSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const built = buildActiveProductionWranglerConfig(SOURCE, make62BindingSnapshot({ readerEnabled: 'true', previewsEnabled: false }), { preserveReader: true });
  const scratch = mkdtempSync(join(tmpdir(), 'bor-active-preserve-'));
  const path = 'wrangler.active-preserve-ci-fixture.generated.jsonc';
  let created = false;
  try {
    writeFileSync(path, JSON.stringify(built.config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    created = true;
    const env = { PATH: process.env.PATH, HOME: scratch, CI: 'true', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };
    const result = spawnSync('npx', ['--yes', 'wrangler@4.172.1', 'versions', 'upload', '--config', path, '--strict', '--keep-vars', '--dry-run', '--outdir', join(scratch, 'bundle')], { encoding: 'utf8', timeout: 150000, maxBuffer: 8 * 1024 * 1024, env });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    if (created) unlinkSync(path);
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('modern snapshot guard refuses unsafe fallback before configuration or upload', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = WORKFLOW.indexOf('const modernBaseline=isModernCompactBaseline(bindings);');
  const end = WORKFLOW.indexOf('if (useActiveSnapshot) {', start);
  assert.ok(start >= 0 && end > start);
  const guard = WORKFLOW.slice(start, end);
  assert.match(guard, /if\(modernBaseline&&!useActiveSnapshot\)throw Error/);
  assert.match(guard, /if\(!previewsEnabled&&!useActiveSnapshot\)throw Error/);
  const evaluate = (overrides = {}) => {
    const state = {
      isModernCompactBaseline,
      bindings: make62BindingSnapshot().version.resources.bindings,
      allowShutdown: false, preserveReader: true, current: 'true',
      previewsEnabled: false, streamAction: 'unchanged', freeAction: 'unchanged',
      publicAction: 'unchanged', smokeAction: 'unchanged',
      process: { env: { BOR_IMAGES_ENABLED: 'false', BOR_BILLING_SHADOW_ENABLED: 'false', APPLY_DB_MIGRATIONS: 'false' } },
      ...overrides
    };
    return runInNewContext(guard + '\nuseActiveSnapshot;', state, { timeout: 1000 });
  };
  assert.equal(evaluate(), true);
  assert.equal(evaluate({ preserveReader: false, current: 'false' }), true);
  for (const override of [
    { allowShutdown: true }, { preserveReader: false },
    { streamAction: 'enable' }, { freeAction: 'enable' },
    { publicAction: 'enable' }, { smokeAction: 'enable' },
    ...['BOR_IMAGES_ENABLED', 'BOR_BILLING_SHADOW_ENABLED', 'APPLY_DB_MIGRATIONS'].map(key => ({
      process: { env: { [key]: 'true' } }
    }))
  ]) {
    assert.throws(() => evaluate(override), /legacy fallback refused/);
  }
  const legacy = { bindings: [{ name: 'DB', type: 'd1' }] };
  assert.throws(() => evaluate(legacy), /preview URLs unavailable/);
  assert.equal(evaluate({ ...legacy, previewsEnabled: true }), false);
});

test('preview attestation rejects absent or non-boolean metadata and builder rejects split traffic', () => {
  const guard = WORKFLOW.indexOf('if(typeof subdomain?.previews_enabled!=="boolean")throw Error');
  const read = WORKFLOW.indexOf('const previewsEnabled=subdomain.previews_enabled;');
  assert.ok(guard >= 0 && read > guard);
  for (const previewsEnabled of [undefined, null, 'false', 0]) {
    const snapshot = make62BindingSnapshot();
    snapshot.subdomain.previews_enabled = previewsEnabled;
    assert.throws(() => buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true }), /subdomain metadata unavailable/);
  }
  const snapshot = make62BindingSnapshot();
  snapshot.deployment.versions = [
    { version_id: ACTIVE_ID, percentage: 90 },
    { version_id: CANDIDATE_ID, percentage: 10 }
  ];
  assert.throws(() => buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true }), /Cannot attest 100% active Worker version/);
});

test('routine snapshot leaves trigger deployment untouched while explicit legacy path retains existing behavior', async () => {
  const { spawnSync } = await import('node:child_process');
  const anchor = WORKFLOW.indexOf('# Active-snapshot releases change the version only.');
  const start = WORKFLOW.indexOf('if [[ "${BOR_ACTIVE_SNAPSHOT_PRESERVE:-false}" == "true" ]]; then', anchor);
  const end = WORKFLOW.indexOf('\n          fi', start);
  assert.ok(anchor >= 0 && start > anchor && end > start);
  const guard = WORKFLOW.slice(start, end + '\n          fi'.length);
  const stub = 'wrangler() { printf "STUB:%s\\n" "$*"; }\n';
  for (const preserve of ['true', 'false', '']) {
    const env = { PATH: process.env.PATH, BOR_ACTIVE_SNAPSHOT_PRESERVE: preserve, BOR_DEPLOY_CONFIG: 'fixture.jsonc' };
    const result = spawnSync('bash', ['-c', 'set -euo pipefail\n' + stub + guard], { encoding: 'utf8', env, timeout: 1000 });
    assert.equal(result.status, 0, result.stderr);
    if (preserve === 'true') {
      assert.match(result.stdout, /Preserving existing production triggers/);
      assert.doesNotMatch(result.stdout, /STUB:/);
    } else {
      assert.match(result.stdout, /STUB:triggers deploy --config fixture\.jsonc/);
    }
  }
});


test('production workflow installs locked dependencies before tests and candidate bundle', () => {
  const install = WORKFLOW.indexOf('      - name: Install locked dependencies\n        run: npm ci\n');
  const validate = WORKFLOW.indexOf('      - name: Test and validate Worker');
  const bundle = WORKFLOW.indexOf('      - name: Select reviewed image deployment configuration');
  assert.ok(install >= 0 && install < validate && validate < bundle);
});


test("routine production snapshot explicitly requires quota and rate-limit bindings", () => {
  const snapshot = make62BindingSnapshot();
  const built = buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true });
  assert.equal(built.config.vars.BOR_REQUIRE_USAGE_BINDINGS, "true");
});

test('1.00 budget increase, routine preservation and rollback use the same active snapshot parity', () => {
  const active=make62BindingSnapshot({textCap:'0.15'});
  const raised=make62BindingSnapshot({textCap:'1.00'});
  const candidate=structuredClone(raised.version);
  candidate.id=CANDIDATE_ID;
  const built=buildActiveProductionWranglerConfig(SOURCE,active,{preserveReader:true,budgetAction:'increase_100'});
  assert.equal(built.reviewedTextBudget,'1.00');
  const unchanged=buildActiveProductionWranglerConfig(SOURCE,active,{preserveReader:true});
  const changed=Object.keys(built.config.vars).filter(k=>built.config.vars[k]!==unchanged.config.vars[k]).sort();
  assert.deepEqual(changed,['BOR_TEXT_AI_DAILY_USD_LIMIT','BOR_TEXT_BACKUP_DAILY_USD_LIMIT']);
  assert.equal(built.config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT,'1.00');
  assert.equal(built.config.vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT,'1.00');
  assert.equal(assertActiveSnapshotRoutineParity(active.version,candidate,{budgetAction:'increase_100'}).bindingCount,62);
  const routine=buildActiveProductionWranglerConfig(SOURCE,raised,{preserveReader:true});
  assert.equal(routine.config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT,'1.00');
  assert.equal(routine.config.vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT,'1.00');
  assert.doesNotThrow(()=>assertActiveSnapshotRoutineParity(raised.version,raised.version));
  const rolled=buildActiveProductionWranglerConfig(SOURCE,raised,{preserveReader:true,budgetAction:'rollback_015'});
  assert.equal(rolled.config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT,'0.15');
  assert.equal(rolled.config.vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT,'0.15');
  assert.equal(assertActiveSnapshotRoutineParity(raised.version,active.version,{budgetAction:'rollback_015'}).bindingCount,62);
});

test('active cron snapshot preserves multiple schedules and distinguishes known empty from unavailable', () => {
  const snapshot = make62BindingSnapshot();
  snapshot.schedules = { schedules: [{ cron: '17 * * * *' }, { cron: '0 3 * * MON' }] };
  const built = buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true });
  assert.deepEqual(built.config.triggers, { crons: ['0 3 * * MON', '17 * * * *'] });
  snapshot.schedules = { schedules: [] };
  assert.equal(buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true }).config.triggers, undefined);
  delete snapshot.schedules;
  assert.throws(() => buildActiveProductionWranglerConfig(SOURCE, snapshot, { preserveReader: true }), /schedules unavailable/);
  for (const invalid of [null, {}, { schedules: null }, { schedules: [{}] }, { schedules: [{ cron: '' }] }, { schedules: [{ cron: '17 * * * *' }, { cron: '17 * * * *' }] }]) {
    assert.throws(() => activeCronSchedules(invalid), /schedules unavailable|cron metadata|Duplicate active Worker cron/);
  }
});

test('promotion cron parity rejects added, removed, or changed live schedules', () => {
  const expected = ['17 * * * *', '0 3 * * MON'];
  assert.doesNotThrow(() => assertActiveCronParity({ schedules: [{ cron: expected[1] }, { cron: expected[0] }] }, expected));
  for (const crons of [[], [expected[0]], [...expected, '0 0 * * *'], [expected[1], '18 * * * *']]) {
    assert.throws(() => assertActiveCronParity({ schedules: crons.map(cron => ({ cron })) }, expected), /schedules changed/);
  }
  assert.match(WORKFLOW, /const schedules=await get\("\/schedules"\)/);
  assert.ok(WORKFLOW.indexOf('assertActiveCronParity(scheduleJson.result') < WORKFLOW.indexOf('wrangler versions deploy "$version_id@100"'));
});


test('preserves an already-approved exact private Push service without changing vars, secrets, Cron or existing service',()=>{
 const before=make62BindingSnapshot(),base=buildActiveProductionWranglerConfig(SOURCE,before,{preserveReader:true});
 const after=make62BindingSnapshot();after.version.resources.bindings.push({name:'BOR_PUSH_SERVICE',type:'service',service:'bor-ai-push-private-live',environment:'production'});
 const built=buildActiveProductionWranglerConfig(SOURCE,after,{preserveReader:true});
 assert.equal(built.bindingCount,base.bindingCount+1);assert.deepEqual(built.config.vars,base.config.vars);assert.deepEqual(built.config.secrets,base.config.secrets);assert.deepEqual(built.config.triggers,base.config.triggers);
 assert.deepEqual(built.config.services,[...base.config.services,{binding:'BOR_PUSH_SERVICE',service:'bor-ai-push-private-live',environment:'production'}]);
 after.version.resources.bindings.at(-1).service='wrong-service';assert.throws(()=>buildActiveProductionWranglerConfig(SOURCE,after,{preserveReader:true}));
});

test('routine release preserves exact active DOKU profile and scoped bindings, never introduces them',()=>{
 const s=make62BindingSnapshot();
 const keys=['SEARCH_DAILY_ATTEMPT_LIMIT_EXA','SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY','SEARCH_PROVIDER','SEARCH_SHARED_BUDGET_ENABLED'];
 const search=Object.fromEntries(s.version.resources.bindings.filter(b=>keys.includes(b.name)).map(b=>[b.name,b.text]));
 s.version.resources.bindings=s.version.resources.bindings.filter(b=>!keys.includes(b.name));
 const profile=JSON.stringify({version:1,search,checkout:'public'});
 s.version.resources.bindings.push({name:'BOR_DOKU_PRODUCTION_PROFILE',type:'plain_text',text:profile},{name:'BOR_DOKU_PRODUCTION_DB',type:'d1',database_id:'d5834173-1608-402e-ba89-9f09c316e0f9'},{name:'BOR_CHECKOUT_LIMITER',type:'ratelimit',namespace_id:'947231855',simple:{limit:5,period:60}},{name:'DOKU_PRODUCTION_CLIENT_ID',type:'secret_text'},{name:'DOKU_PRODUCTION_SECRET_KEY',type:'secret_text'});
 const built=buildActiveProductionWranglerConfig(SOURCE,s,{preserveReader:true});
 assert.equal(built.config.vars.BOR_DOKU_PRODUCTION_PROFILE,profile);
 assert.ok(keys.every(k=>!(k in built.config.vars)));
 assert.ok(built.config.d1_databases.some(b=>b.binding==='BOR_DOKU_PRODUCTION_DB'));
 assert.ok(built.config.ratelimits.some(b=>b.name==='BOR_CHECKOUT_LIMITER'));
 assert.ok(built.config.secrets.required.includes('DOKU_PRODUCTION_SECRET_KEY'));
 const bad=structuredClone(s);bad.version.resources.bindings.find(b=>b.name==='BOR_DOKU_PRODUCTION_DB').database_id='wrong';
 assert.throws(()=>buildActiveProductionWranglerConfig(SOURCE,bad,{preserveReader:true}),/Unsupported active binding/);
 const missing=structuredClone(s);missing.version.resources.bindings=missing.version.resources.bindings.filter(b=>b.name!=='DOKU_PRODUCTION_SECRET_KEY');
 assert.throws(()=>buildActiveProductionWranglerConfig(SOURCE,missing,{preserveReader:true}),/DOKU infrastructure/);
});
