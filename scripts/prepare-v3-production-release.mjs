// Generates an INACTIVE production version configuration. This script never calls Cloudflare.
// Upload only via Wrangler `versions upload --keep-vars --strict`; NEVER `wrangler deploy`.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { preserveActiveVars } from './active-binding-config.mjs';

const ORIGINAL = new URL('../wrangler.jsonc', import.meta.url);
const OUTPUT = new URL('../wrangler.v3-production.generated.jsonc', import.meta.url);
const PROD_DB = 'd71231a9-9a04-471c-b904-d1bc843940aa';
const REQUIRED_SECRET_NAMES = Object.freeze([
  'BOR_ACCOUNT_RECOVERY_KEY', 'BOR_TEXT_BACKUP_API_KEY',
  'BOR_WEB_SEARCH_OPENAI_KEY', 'EGRESS_PROXY_TOKEN',
  'GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_REDIRECT_URI', 'GITHUB_TOKEN_ENCRYPTION_KEY',
  'GOOGLE_CLIENT_ID', 'TAVILY_API_KEY',
  'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'
]);

export function prepareV3ProductionReleaseConfig(source) {
  if (!source || source.name !== 'ai-command-center' || source.main !== 'src/index.js' ||
      !Array.isArray(source.d1_databases) || source.d1_databases.length !== 1 ||
      source.d1_databases[0].binding !== 'DB' || source.d1_databases[0].database_id !== PROD_DB ||
      !Array.isArray(source.ratelimits) || source.ratelimits.length !== 1 ||
      source.ratelimits[0].name !== 'CHAT_LIMITER' || source.ratelimits[0].namespace_id !== '947231001' ||
      source.assets?.binding !== 'ASSETS' || source.assets.directory !== './public' ||
      !Array.isArray(source.assets.run_worker_first) || !source.assets.run_worker_first.includes('/') ||
      source.ai?.binding !== 'AI' || !Array.isArray(source.services) ||
      source.services.length !== 1 || source.services[0].binding !== 'BOR_VOICE_STATUS') {
    throw new Error('unexpected_production_source_configuration');
  }
  // Avoid merging stale source vars. Cloudflare has newer protected production values,
  // including search-v2 budgets and account eligibility, that must survive unchanged.
  const cfg = {
    $schema: source.$schema,
    name: source.name,
    main: source.main,
    compatibility_date: source.compatibility_date,
    compatibility_flags: [...(source.compatibility_flags || [])],
    ai: structuredClone(source.ai),
    previews: structuredClone(source.previews || {}),
    ratelimits: structuredClone(source.ratelimits),
    assets: structuredClone(source.assets),
    d1_databases: structuredClone(source.d1_databases),
    services: structuredClone(source.services),
    vars: { BOR_VOICE_ENABLED: 'false' },
    secrets: { required: [...REQUIRED_SECRET_NAMES] }
  };
  if (cfg.name !== 'ai-command-center' || cfg.d1_databases[0].database_id !== PROD_DB ||
      Object.keys(cfg.vars).join(',') !== 'BOR_VOICE_ENABLED' || cfg.vars.BOR_VOICE_ENABLED !== 'false' ||
      cfg.routes || cfg.route || cfg.triggers || cfg.unsafe) {
    throw new Error('production_release_invariants_failed');
  }
  return cfg;
}

// Active-baseline inventory for the reviewed 49-binding release. No values here.
export const REQUIRED_ACTIVE_VARS = Object.freeze([
  'BOR_ACCOUNT_RECOVERY_ENABLED', 'BOR_FEEDBACK_REPORT_OWNER_ID',
  'BOR_GITHUB_CHAT_TOOLS_ENABLED', 'BOR_GPT_OSS_DAILY_USD_LIMIT', 'BOR_GPT_OSS_ENABLED',
  'BOR_IMAGES_ENABLED', 'BOR_PLUGIN_TOOL_DAILY_USD_LIMIT', 'BOR_TEXT_AI_DAILY_USD_LIMIT',
  'BOR_TEXT_BACKUP_DAILY_USD_LIMIT', 'BOR_TEXT_BACKUP_ENABLED', 'BOR_TEXT_LUNA_PRIMARY',
  'BOR_VISION_ENABLED', 'BOR_VOICE_ENABLED', 'BOR_WEB_SEARCH_DAILY_CALLS',
  'BOR_WEB_SEARCH_DAILY_MICRO_USD', 'BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED',
  'BOR_WEB_SEARCH_KILL_SWITCH', 'BOR_WEB_SEARCH_MODE', 'BOR_WEB_SEARCH_MONTHLY_MICRO_USD',
  'BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD', 'BOR_WEB_SEARCH_OPENAI_MODEL',
  'BOR_WEB_SEARCH_PILOT_USER_IDS', 'BOR_WEB_SEARCH_USER_DAILY_CALLS',
  'SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY', 'SEARCH_PROVIDER', 'SEARCH_SHARED_BUDGET_ENABLED',
  'TAVILY_EXTRACT_DAILY_URL_LIMIT', 'URL_READER_ENABLED', 'URL_READER_PROVIDER',
  'VISION_DAILY_LIMIT_GLOBAL', 'VISION_DAILY_LIMIT_GUEST', 'VISION_DAILY_LIMIT_USER'
]);
const REQUIRED_INFRA = Object.freeze(['AI:ai','ASSETS:assets','DB:d1','CHAT_LIMITER:ratelimit','BOR_VOICE_STATUS:service']);

// Pure, review-only integration. A caller must supply a freshly verified active
// snapshot. The returned config contains private plain-text settings; never log
// or commit it. Resource identity and full uploaded-version parity still require
// independent verification. This function does not authorize or perform upload.
export function prepareActiveBaselineReleaseConfig(source, active) {
  const config = prepareV3ProductionReleaseConfig(source);
  const {vars, bindingCount} = preserveActiveVars(active, REQUIRED_SECRET_NAMES,
    REQUIRED_INFRA, REQUIRED_ACTIVE_VARS);
  if (bindingCount !== 49) throw new Error('Unexpected binding count');
  return {...config, vars};
}

export const PRODUCTION_UPLOAD_ARGS = Object.freeze([
  'versions', 'upload', '--keep-vars', '--strict',
  '--config', 'wrangler.v3-production.generated.jsonc'
]);

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const config = prepareV3ProductionReleaseConfig(JSON.parse(readFileSync(ORIGINAL, 'utf8')));
  writeFileSync(OUTPUT, JSON.stringify(config, null, 2) + '\n', {flag:'w', mode:0o600});
  process.stdout.write('Generated production version configuration without changing production.\n');
  process.stdout.write('A separate controlled upload must use --keep-vars --strict; do not use wrangler deploy.\n');
}
