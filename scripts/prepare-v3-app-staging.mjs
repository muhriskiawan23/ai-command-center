// Generate a conservative, isolated full-app staging configuration.
// No Cloudflare network call, secret read, D1 mutation or deployment occurs here.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const SOURCE_URL = new URL('../wrangler.jsonc', import.meta.url);
const OUTPUT_URL = new URL('../wrangler.v3-app-staging.generated.jsonc', import.meta.url);
const PROD_WORKER = 'ai-command-center';
const PROD_DB = 'd71231a9-9a04-471c-b904-d1bc843940aa';
const STAGE_WORKER = 'bor-ai-v3-app-staging';
const SHARED_STAGING_DB = '9a95595b-4e69-422f-89f5-58fed3a4e07f';
const STAGE_DB = 'b3df3d18-d572-428d-bce5-c1442a71f90f';
// Explicitly reviewed routing and runtime behavior; future drift requires review.
const REVIEWED_DATE = '2026-10-28';
const STAGE_LIMITER_NAMESPACE = '947231030';
const REVIEWED_FLAGS = ['enable_request_signal'];
const REVIEWED_ASSET_ROUTES = ['/', '/index.html'];

export function prepareV3AppStagingConfig(source, stageDatabaseId = STAGE_DB) {
  if (!source || source.name !== PROD_WORKER || source.main !== 'src/index.js' ||
      !Array.isArray(source.d1_databases) || source.d1_databases.length !== 1 ||
      source.d1_databases[0].database_id !== PROD_DB ||
      source.d1_databases[0].binding !== 'DB' ||
      !source.assets || source.assets.binding !== 'ASSETS' ||
      source.assets.directory !== './public' ||
      !source.ai || source.ai.binding !== 'AI' ||
      source.compatibility_date !== REVIEWED_DATE ||
      !Array.isArray(source.ratelimits) || source.ratelimits.length !== 1 ||
      source.ratelimits[0]?.name !== 'CHAT_LIMITER' ||
      typeof source.ratelimits[0]?.namespace_id !== 'string' ||
      !/^[1-9][0-9]*$/.test(source.ratelimits[0].namespace_id) ||
      source.ratelimits[0].namespace_id === STAGE_LIMITER_NAMESPACE ||
      !Array.isArray(source.compatibility_flags) || JSON.stringify(source.compatibility_flags) !== JSON.stringify(REVIEWED_FLAGS) ||
      !Array.isArray(source.assets.run_worker_first) || JSON.stringify(source.assets.run_worker_first) !== JSON.stringify(REVIEWED_ASSET_ROUTES) ||
      Object.keys(source.assets).some(key => !['directory', 'binding', 'run_worker_first'].includes(key))) {
    throw new Error('unexpected_source_config: review source config before generating staging');
  }
  if (stageDatabaseId !== STAGE_DB || stageDatabaseId === PROD_DB || stageDatabaseId === SHARED_STAGING_DB) {
    throw new Error('unapproved_staging_database: refuse to target arbitrary or production D1');
  }
  const cfg = {
    $schema: source.$schema,
    name: STAGE_WORKER,
    main: 'src/index.js',
    compatibility_date: REVIEWED_DATE,
    compatibility_flags: [...REVIEWED_FLAGS],
    workers_dev: false,
    preview_urls: false,
    // No real Workers AI binding: zero text caps alone do not guard all
    // conversion/inference entrypoints. Synthetic browser tests inject their own fake AI.
    ratelimits: [{name: 'CHAT_LIMITER', namespace_id: STAGE_LIMITER_NAMESPACE, simple: {limit: 12, period: 60}}],
    assets: { directory: './public', binding: 'ASSETS', run_worker_first: [...REVIEWED_ASSET_ROUTES] },
    d1_databases: [{binding: 'DB', database_name: 'bor-ai-v3-isolated-staging-20261130', database_id: STAGE_DB, migrations_dir: 'migrations'}],
    vars: {
      BOR_REQUIRE_USAGE_BINDINGS: "true",
      // F7 review pilot requires separate approval for HTTP, ticks and retention.
      BOR_CORE_AUTOMATIONS_ENABLED: 'false',
      BOR_CORE_AUTOMATION_TICK_ENABLED: 'false',
      BOR_CORE_AUTOMATION_RETENTION_ENABLED: 'false',
      // Shared Core read and write pilots remain explicitly disabled before protected activation.
      BOR_CORE_TASKS_READ_ENABLED: 'false',
      BOR_CORE_JOURNAL_READ_ENABLED: 'false',
      BOR_CORE_JOURNAL_LIST_ENABLED: 'false',
      BOR_CORE_RECOVERY_PILOT_ENABLED: 'false',
      BOR_CORE_OPENAI_RECOVERY_READ_ENABLED: 'false',
      BOR_CORE_RESEARCH_HANDOFF_ENABLED: 'false',
      BOR_CORE_STUDIO_REPORT_ENABLED: 'false',
      BOR_CORE_STUDIO_INSPECT_ENABLED: 'false',
      BOR_CORE_STUDIO_REPORT_STORE_ENABLED: 'false',
      BOR_CORE_CONNECTORS_READ_ENABLED: 'false',
      BOR_VOICE_ENABLED: 'false',
      BOR_WEB_SEARCH_MODE: 'off',
      SEARCH_PROVIDER: 'disabled',
      BOR_WEB_SEARCH_DAILY_CALLS: '0',
      BOR_WEB_SEARCH_USER_DAILY_CALLS: '0',
      BOR_WEB_SEARCH_DAILY_MICRO_USD: '0',
      BOR_WEB_SEARCH_MONTHLY_MICRO_USD: '0',
      BOR_PLUGIN_TOOL_DAILY_USD_LIMIT: '0',
      BOR_WEB_SEARCH_KILL_SWITCH: 'true',
      BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED: 'false',
      BOR_WEB_SEARCH_PILOT_USER_IDS: '',
      URL_READER_ENABLED: 'false',
      TAVILY_EXTRACT_DAILY_URL_LIMIT: '0',
      BOR_GITHUB_CHAT_TOOLS_ENABLED: 'false',
      BOR_GPT_OSS_ENABLED: 'false',
      BOR_TEXT_BACKUP_ENABLED: 'false',
      BOR_TEXT_LUNA_PRIMARY: 'false',
      BOR_TEXT_AI_DAILY_USD_LIMIT: '0',
      BOR_TEXT_BACKUP_DAILY_USD_LIMIT: '0',
      BOR_WORKERS_TEXT_SETTLEMENT_ENABLED: 'false',
      BOR_LUNA_TEXT_SETTLEMENT_ENABLED: 'false',
      BOR_GROQ_EVALUATION_ENABLED: 'false',
      BOR_VISION_ENABLED: 'false',
      BOR_IMAGES_ENABLED: 'false',
      BOR_ACCOUNT_RECOVERY_ENABLED: 'false',
      SEARCH_SHARED_BUDGET_ENABLED: 'true'
    }
  };
  if (cfg.name === PROD_WORKER || cfg.workers_dev !== false || cfg.preview_urls !== false || cfg.d1_databases.some(db=>[PROD_DB,SHARED_STAGING_DB].includes(db.database_id)) ||
      cfg.routes || cfg.route || cfg.triggers || cfg.services || cfg.ai || cfg.queues || cfg.r2_buckets || cfg.kv_namespaces || cfg.durable_objects || cfg.workflows || cfg.hyperdrive ||
      Object.values(cfg.vars).some(v=>typeof v !== 'string')) {
    throw new Error('staging_isolation_invariant_failed');
  }
  return cfg;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const source = JSON.parse(readFileSync(SOURCE_URL, 'utf8'));
  const cfg = prepareV3AppStagingConfig(source, process.argv[2] || STAGE_DB);
  writeFileSync(OUTPUT_URL, JSON.stringify(cfg, null, 2) + '\n', {flag: 'w', mode: 0o600});
  process.stdout.write('Generated isolated BOR AI V3 staging config (no deploy): wrangler.v3-app-staging.generated.jsonc\n');
}
