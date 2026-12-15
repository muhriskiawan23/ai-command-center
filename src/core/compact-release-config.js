// Compact non-secret production configuration. No packed secrets or arbitrary env overrides.
export const COMPACT_RELEASE_BINDING = 'BOR_CORE_RELEASE_CONFIG';
export const PHASE_ONE_FLAGS = Object.freeze([
  'BOR_CORE_TASKS_READ_ENABLED',
  'BOR_CORE_JOURNAL_READ_ENABLED',
  'BOR_CORE_JOURNAL_LIST_ENABLED',
  'BOR_CORE_CONNECTORS_READ_ENABLED',
  'BOR_CORE_RESEARCH_HANDOFF_ENABLED',
  'BOR_CORE_STUDIO_REPORT_ENABLED',
  'BOR_CORE_STUDIO_INSPECT_ENABLED',
  'BOR_CORE_STUDIO_REPORT_STORE_ENABLED',
  'BOR_CORE_AUTOMATIONS_ENABLED',
]);
export const DEFERRED_FLAGS = Object.freeze([
  'BOR_CORE_AUTOMATION_RETENTION_ENABLED',
  'BOR_CORE_AUTOMATION_TICK_ENABLED',
  'BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED',
  'BOR_CORE_DURABLE_CHAT_ADMISSION',
  'BOR_CORE_OPENAI_RECOVERY_READ_ENABLED',
  'BOR_CORE_RECOVERY_PILOT_ENABLED',
  'BOR_CORE_STRICT_PROVIDER_DISPATCH',
  'BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED',
  'BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED',
  'BOR_FORGE_STAGING_ENABLED',
  'DANA_COMMERCIAL_CHECKOUT_ENABLED',
  'DANA_COMMERCIAL_METERING_ENABLED',
  'DANA_COMMERCIAL_NOTIFY_ENABLED',
]);
const allFlags = [...PHASE_ONE_FLAGS, ...DEFERRED_FLAGS];
const controlled = [...allFlags, 'DANA_COMMERCIAL_MODE'];
// Initial upload must use this all-off value. Later activation requires separate gate acceptance.
export const INITIAL_COMPACT_RELEASE_CONFIG = '{"version":1,"enabled":[]}';

// Explicit, versioned snapshot of the existing Free production quota values.
// Do not broaden the allowlist to credentials, bindings or feature switches.
export const FREE_QUOTA_BINDING = 'BOR_FREE_QUOTA_PROFILE';
export const FREE_QUOTA_VERSION = 'free-quota-v1';
export const FREE_QUOTA_VALUES = Object.freeze({
  BOR_FILE_DAILY_LIMIT_USER: '5',
  BOR_GUEST_NETWORK_DAILY_SESSIONS: '10',
  BOR_GUEST_NETWORK_DAILY_UNITS: '150',
  BOR_MULTI_AGENT_DAILY_LIMIT_USER: '10',
  BOR_SEARCH_TURN_DAILY_LIMIT_GUEST: '1',
  BOR_SEARCH_TURN_DAILY_LIMIT_USER: '10',
  BOR_WEB_SEARCH_DAILY_CALLS: '3',
  BOR_WEB_SEARCH_DAILY_MICRO_USD: '780000',
  BOR_WEB_SEARCH_MONTHLY_MICRO_USD: '1300000',
  BOR_WEB_SEARCH_USER_DAILY_CALLS: '3',
  VISION_DAILY_LIMIT_GLOBAL: '40',
  VISION_DAILY_LIMIT_GUEST: '2',
  VISION_DAILY_LIMIT_USER: '8',
});

export function resolveFreeQuotaEnv(env) {
  if (!(FREE_QUOTA_BINDING in env)) return env;
  // Never accept a partial or mixed migration: legacy defaults could raise caps.
  if (env[FREE_QUOTA_BINDING] !== FREE_QUOTA_VERSION ||
      Object.keys(FREE_QUOTA_VALUES).some(key => key in env)) {
    throw new Error('free_quota_profile_invalid');
  }
  return { ...env, ...FREE_QUOTA_VALUES };
}

export function resolveCompactReleaseEnv(env) {
  env = resolveFreeQuotaEnv(env);
  if (!(COMPACT_RELEASE_BINDING in env)) return env; // unchanged existing staging/local behavior
  const raw = env[COMPACT_RELEASE_BINDING];
  const overrides = Object.fromEntries(allFlags.map(key => [key, 'false']));
  overrides.DANA_COMMERCIAL_MODE = 'disabled';
  // Ambiguous packed + legacy configuration fails closed, never silently enables a capability.
  if (!controlled.some(key => key in env) && typeof raw === 'string' && raw.length <= 4096) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Object.getPrototypeOf(parsed) === Object.prototype &&
          Object.keys(parsed).length === 2 && Object.hasOwn(parsed, 'version') &&
          Object.hasOwn(parsed, 'enabled') && parsed.version === 1 &&
          Array.isArray(parsed.enabled) && parsed.enabled.length <= PHASE_ONE_FLAGS.length &&
          new Set(parsed.enabled).size === parsed.enabled.length &&
          parsed.enabled.every(key => PHASE_ONE_FLAGS.includes(key))) {
        for (const key of parsed.enabled) overrides[key] = 'true';
      }
    } catch { /* malformed config leaves all controlled flags off */ }
  }
  // Use a shallow overlay: keep all original platform binding objects and existing values unchanged.
  return { ...env, ...overrides };
}
