// Build a complete, fail-closed Wrangler deploy config from the active 100%
// production Worker snapshot so routine releases preserve all 62+ bindings
// (compact release profile, free quota profile, R2, Queue, D1, secrets, vars).
import { resolveCompactReleaseEnv } from '../src/core/compact-release-config.js';
import {DOKU_PROFILE_BINDING,resolveDokuProductionProfile} from '../src/doku-production-profile.js';
import {DOKU_PRODUCTION_LEDGER_ID} from '../src/doku-production-runtime.js';
import { assertRoutineBindingParity } from './routine-release-binding-parity.mjs';
import { assertTextBudgetParity, chooseTextBudget } from './text-budget-release.mjs';

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PROD_DB_ID = 'd71231a9-9a04-471c-b904-d1bc843940aa';

/**
 * Returns true when active bindings use compact v757+ metadata (compact release
 * config, free quota profile, R2, or Queue) rather than the legacy pre-v757 layout.
 */
export function isModernCompactBaseline(bindings) {
  if (!Array.isArray(bindings)) return false;
  return bindings.some((b) =>
    b?.name === 'BOR_FREE_QUOTA_PROFILE' ||
    b?.name === 'BOR_CORE_RELEASE_CONFIG' ||
    b?.type === 'r2_bucket' ||
    b?.type === 'queue'
  );
}

// Cron schedules are script-level settings, not version bindings. The caller
// must attest the GET /schedules result; never infer an empty list on failure.
export function activeCronSchedules(result) {
  if (!Array.isArray(result?.schedules)) throw new Error('Active Worker schedules unavailable');
  const crons = result.schedules.map((schedule) => {
    const cron = schedule?.cron;
    if (typeof cron !== 'string' || cron !== cron.trim() || cron.split(/\s+/).length !== 5 || /[\r\n]/.test(cron)) {
      throw new Error('Invalid active Worker cron metadata');
    }
    return cron;
  });
  if (new Set(crons).size !== crons.length) throw new Error('Duplicate active Worker cron schedule');
  return crons.sort();
}

export function assertActiveCronParity(result, expected) {
  if (!Array.isArray(expected) || JSON.stringify(activeCronSchedules(result)) !== JSON.stringify([...expected].sort())) {
    throw new Error('Active Worker cron schedules changed after preflight; aborting promotion');
  }
}

function indexBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length === 0) {
    throw new Error('Active Worker bindings unavailable');
  }
  const map = new Map();
  for (const binding of bindings) {
    if (typeof binding?.name !== 'string' || !binding.name || typeof binding?.type !== 'string' || !binding.type) {
      throw new Error('Invalid active Worker binding metadata');
    }
    if (map.has(binding.name)) {
      throw new Error('Duplicate active Worker binding: ' + binding.name);
    }
    map.set(binding.name, binding);
  }
  return map;
}

function validateSourceConfig(source) {
  if (source?.name !== 'ai-command-center' ||
      source.main !== 'src/index.js' ||
      source.ai?.binding !== 'AI' ||
      source.ai?.remote !== true ||
      source.assets?.directory !== './public' ||
      source.assets?.binding !== 'ASSETS' ||
      source.d1_databases?.length !== 1 ||
      source.d1_databases[0].binding !== 'DB' ||
      source.d1_databases[0].database_id !== PROD_DB_ID ||
      source.services?.length !== 1 ||
      source.services[0].binding !== 'BOR_VOICE_STATUS' ||
      source.services[0].service !== 'bor-ai-voice-staging' ||
      source.ratelimits?.length !== 1 ||
      source.ratelimits[0].name !== 'CHAT_LIMITER' ||
      source.ratelimits[0].namespace_id !== '947231001' ||
      source.ratelimits[0].simple?.limit !== 20 ||
      source.ratelimits[0].simple?.period !== 60) {
    throw new Error('Active production config source mismatch');
  }
}

/**
 * Constructs a Wrangler config matching the live 100%-active production Worker
 * version, preserving every plain-text var, secret name, and infra binding.
 */
export function buildActiveProductionWranglerConfig(source, snapshot, options = {}) {
  validateSourceConfig(source);
  const {
    preserveReader = false,
    allowReaderShutdown = false,
    budgetAction = 'unchanged'
  } = options;

  const traffic = snapshot?.deployment?.versions;
  if (!Array.isArray(traffic) || traffic.length !== 1 || traffic[0]?.percentage !== 100 || !UUID_RE.test(traffic[0]?.version_id ?? '')) {
    throw new Error('Cannot attest 100% active Worker version');
  }
  const version = snapshot?.version;
  if (!version || version.id !== traffic[0].version_id) {
    throw new Error('Active version metadata mismatch');
  }
  const subdomain = snapshot?.subdomain;
  if (typeof subdomain?.enabled !== 'boolean' || subdomain.enabled !== true || typeof subdomain?.previews_enabled !== 'boolean') {
    throw new Error('Active subdomain metadata unavailable');
  }
  const rt = version.resources?.script_runtime;
  if (!rt?.compatibility_date || !Array.isArray(rt?.compatibility_flags) ||
      !rt.assets?.html_handling || !rt.assets?.not_found_handling || !Array.isArray(rt.assets?.raw_run_worker_first)) {
    throw new Error('Active script runtime metadata unavailable');
  }

  const crons = activeCronSchedules(snapshot?.schedules);
  const bindings = version.resources?.bindings;
  const byName = indexBindings(bindings);
  const hasDoku=byName.has(DOKU_PROFILE_BINDING);
  const vars = {};
  const secretNames = [];
  const d1Databases = [];
  const services = [];
  const ratelimits = [];
  const r2Buckets = [];
  const queueProducers = [];
  let hasAi = false;
  let hasAssets = false;

  for (const b of bindings) {
    if (b.type === 'plain_text') {
      if (typeof b.text !== 'string') throw new Error('Plain-text binding missing text: ' + b.name);
      vars[b.name] = b.text;
    } else if (b.type === 'secret_text') {
      secretNames.push(b.name);
    } else if (b.type === 'ai' && b.name === 'AI') {
      hasAi = true;
    } else if (b.type === 'assets' && b.name === 'ASSETS') {
      hasAssets = true;
    } else if (b.type === 'd1' && b.name === 'DB' && b.database_id === PROD_DB_ID) {
      // Match Wrangler's remote metadata mapper so --strict sees no local-only diff.
      d1Databases.push({ binding: 'DB', database_id: b.database_id });
    } else if (hasDoku && b.type === 'd1' && b.name === 'BOR_DOKU_PRODUCTION_DB' && b.database_id === DOKU_PRODUCTION_LEDGER_ID) {
      d1Databases.push({ binding: b.name, database_id: b.database_id });
    } else if (hasDoku && b.type === 'ratelimit' && b.name === 'BOR_CHECKOUT_LIMITER' && String(b.namespace_id)==='947231855' && b.simple?.limit===5 && b.simple?.period===60) {
      ratelimits.push({ name: b.name, namespace_id: String(b.namespace_id), simple: { limit: b.simple.limit, period: b.simple.period } });
    } else if (b.type === 'service' && ((b.name === 'BOR_VOICE_STATUS' && typeof b.service === 'string' && b.service) || (b.name === 'BOR_PUSH_SERVICE' && b.service === 'bor-ai-push-private-live' && (!b.environment || b.environment === 'production')))) {
      services.push({ binding: b.name, service: b.service, environment: b.environment || 'production' });
    } else if (b.type === 'ratelimit' && b.name === 'CHAT_LIMITER' && b.simple?.limit === 20 && b.simple?.period === 60) {
      ratelimits.push({ name: b.name, namespace_id: String(b.namespace_id), simple: { limit: b.simple.limit, period: b.simple.period } });
    } else if (b.type === 'r2_bucket' && typeof b.bucket_name === 'string' && b.bucket_name) {
      r2Buckets.push({ binding: b.name, bucket_name: b.bucket_name });
    } else if (b.type === 'queue' && typeof b.queue_name === 'string' && b.queue_name) {
      queueProducers.push({ binding: b.name, queue: b.queue_name });
    } else {
      throw new Error('Unsupported active binding in routine production snapshot: ' + b.name + ':' + b.type);
    }
  }

  // Production inference must never bypass D1 quotas or the required rate limiter.
  vars.BOR_REQUIRE_USAGE_BINDINGS = "true";

  if (!hasAi || !hasAssets || d1Databases.length !== (hasDoku?2:1) || (!services.some(s=>s.binding==='BOR_VOICE_STATUS') || services.length>2) || ratelimits.length !== (hasDoku?2:1)) {
    throw new Error('Required core infrastructure bindings missing from active version');
  }
  if(hasDoku){
    resolveDokuProductionProfile(vars);
    if(!d1Databases.some(b=>b.binding==='BOR_DOKU_PRODUCTION_DB')||!ratelimits.some(b=>b.name==='BOR_CHECKOUT_LIMITER')||
      !['DOKU_PRODUCTION_CLIENT_ID','DOKU_PRODUCTION_SECRET_KEY'].every(n=>secretNames.includes(n)))throw new Error('Active DOKU infrastructure is incomplete');
  }
  // Routine releases may preserve, never introduce, an already-active image
  // feature, and only in the capped daily-budget mode.
  const dailyLimit = Number(vars.BOR_PAID_DAILY_USD_LIMIT);
  const dailyImages = vars.BOR_IMAGES_ENABLED === 'true' && vars.OPENAI_IMAGE_MODEL === 'gpt-image-2' &&
    dailyLimit >= 0.1 && dailyLimit <= 5 && vars.BOR_IMAGE_COMMERCIAL_LEDGER_ENABLED !== 'true' &&
    secretNames.includes('BOR_IMAGE_OPENAI_API_KEY') && r2Buckets.filter(b => b.binding !== 'BOR_LIBRARY_BUCKET').length === 1 && queueProducers.length === 1;
  if (vars.BOR_IMAGES_ENABLED !== 'false' && !dailyImages) {
    throw new Error('Active production image flag must be false or a capped daily-budget configuration');
  }

  const activeReader = vars.URL_READER_ENABLED;
  if (!['true', 'false'].includes(activeReader)) {
    throw new Error('Active URL Reader flag is unverifiable; refuse release');
  }
  if (activeReader === 'true') {
    if (allowReaderShutdown) {
      throw new Error('Reader preservation and shutdown approvals are mutually exclusive');
    }
    if (!preserveReader) {
      throw new Error('Release would disable currently active URL Reader; choose reviewed preservation or explicit shutdown');
    }
    if (vars.URL_READER_PROVIDER !== 'tavily') {
      throw new Error('Only the existing managed Tavily Reader may be preserved');
    }
    if (!/^[1-9][0-9]?$/.test(vars.TAVILY_EXTRACT_DAILY_URL_LIMIT || '') || Number(vars.TAVILY_EXTRACT_DAILY_URL_LIMIT) > 8) {
      throw new Error('Active Tavily Extract quota must be a positive integer at most 8 URLs per day');
    }
    if (byName.get('TAVILY_API_KEY')?.type !== 'secret_text') {
      throw new Error('Active Tavily API secret binding is not verifiable by name/type');
    }
  }

  let reviewedTextBudget = null;
  if (budgetAction !== 'unchanged') {
    const context = {
      preserveReader: activeReader === 'true' ? preserveReader : true,
      lunaPrimary: vars.BOR_TEXT_LUNA_PRIMARY === 'true',
      freeAction: 'unchanged',
      publicAction: 'unchanged',
      smokeAction: 'unchanged',
      streamAction: 'unchanged'
    };
    const nextCap = chooseTextBudget(bindings, budgetAction, context);
    vars.BOR_TEXT_AI_DAILY_USD_LIMIT = nextCap;
    vars.BOR_TEXT_BACKUP_DAILY_USD_LIMIT = nextCap;
    reviewedTextBudget = nextCap;
  }

  // Verify the resolved compact release + free quota vars are valid at runtime.
  resolveCompactReleaseEnv(vars);

  secretNames.sort();
  const config = {
    $schema: source.$schema,
    name: source.name,
    main: source.main,
    workers_dev: subdomain.enabled,
    preview_urls: subdomain.previews_enabled,
    compatibility_date: rt.compatibility_date,
    compatibility_flags: [...rt.compatibility_flags],
    ai: { binding: 'AI', remote: true },
    previews: { ai: { binding: 'AI' } },
    assets: {
      directory: './public',
      binding: 'ASSETS',
      run_worker_first: [...rt.assets.raw_run_worker_first],
      html_handling: rt.assets.html_handling,
      not_found_handling: rt.assets.not_found_handling
    },
    d1_databases: d1Databases,
    services,
    ratelimits,
    ...(crons.length ? { triggers: { crons } } : {}),
    ...(r2Buckets.length ? { r2_buckets: r2Buckets } : {}),
    ...(queueProducers.length ? { queues: { producers: queueProducers } } : {}),
    vars,
    secrets: { required: secretNames },
    keep_vars: true
  };

  return {
    config,
    bindingCount: bindings.length,
    activeVersionId: version.id,
    previewsEnabled: subdomain.previews_enabled,
    signedGuest: vars.BOR_SIGNED_GUEST_ENABLED === 'true',
    urlBudget: activeReader === 'true' ? Number(vars.TAVILY_EXTRACT_DAILY_URL_LIMIT) : 0,
    readerEnabled: activeReader === 'true',
    reviewedTextBudget
  };
}

/**
 * Verifies post-upload candidate parity against the active snapshot before promotion.
 */
export function assertActiveSnapshotRoutineParity(activeVersion, candidateVersion, options = {}) {
  const { budgetAction = 'unchanged' } = options;
  const result = budgetAction !== 'unchanged'
    ? assertTextBudgetParity(
        activeVersion,
        candidateVersion,
        budgetAction,
        {
          preserveReader: true,
          lunaPrimary: true,
          freeAction: 'unchanged',
          publicAction: 'unchanged',
          smokeAction: 'unchanged',
          streamAction: 'unchanged'
        },
        assertRoutineBindingParity
      )
    : assertRoutineBindingParity(activeVersion, candidateVersion);

  const activeRt = activeVersion?.resources?.script_runtime;
  const candidateRt = candidateVersion?.resources?.script_runtime;
  if (!activeRt || !candidateRt ||
      activeRt.compatibility_date !== candidateRt.compatibility_date ||
      JSON.stringify([...(activeRt.compatibility_flags || [])].sort()) !== JSON.stringify([...(candidateRt.compatibility_flags || [])].sort()) ||
      JSON.stringify(activeRt.assets) !== JSON.stringify(candidateRt.assets)) {
    throw new Error('Routine release script_runtime parity failed');
  }
  return result;
}
