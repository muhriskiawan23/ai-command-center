// Compact non-secret production configuration. No packed secrets or arbitrary env overrides.
export const COMPACT_RELEASE_BINDING = 'BOR_CORE_RELEASE_CONFIG';
export const CLEANUP_SCHEMA_BINDING = 'BOR_CORE_CLEANUP_SCHEMA_READY';
export const CLEANUP_SCHEMA_VERSION = 'memory-studio-v1';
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
export const MEMORY_FLAG = 'BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED';
export const SAFETY_FLAGS = Object.freeze([
  'BOR_CORE_STUDIO_CLEANUP_QUEUE_ENABLED',
  'BOR_CORE_WORKSPACE_MEMORY_BATCH_FENCE_ENABLED',
]);
export const DEFERRED_FLAGS = Object.freeze([
  'BOR_CORE_AUTOMATION_RETENTION_ENABLED',
  'BOR_CORE_AUTOMATION_TICK_ENABLED',
  'BOR_CORE_DURABLE_CHAT_ADMISSION',
  'BOR_CORE_OPENAI_RECOVERY_READ_ENABLED',
  'BOR_CORE_RECOVERY_PILOT_ENABLED',
  'BOR_CORE_STRICT_PROVIDER_DISPATCH',
  'BOR_FORGE_STAGING_ENABLED',
  'DANA_COMMERCIAL_CHECKOUT_ENABLED',
  'DANA_COMMERCIAL_METERING_ENABLED',
  'DANA_COMMERCIAL_NOTIFY_ENABLED',
]);
const admitted = [...PHASE_ONE_FLAGS, MEMORY_FLAG];
const allFlags = [...admitted, ...SAFETY_FLAGS, ...DEFERRED_FLAGS];
const controlled = [...allFlags, 'DANA_COMMERCIAL_MODE'];
export const INITIAL_COMPACT_RELEASE_CONFIG = '{"version":1,"enabled":[]}';

export function resolveCompactReleaseEnv(env) {
  if (!(COMPACT_RELEASE_BINDING in env) && !(CLEANUP_SCHEMA_BINDING in env)) return env;
  const raw = env[COMPACT_RELEASE_BINDING];
  const schemaReady = env[CLEANUP_SCHEMA_BINDING] === CLEANUP_SCHEMA_VERSION;
  const overrides = Object.fromEntries(allFlags.map(key => [key, 'false']));
  overrides.DANA_COMMERCIAL_MODE = 'disabled';
  // Once the paired schema is installed, feature rollback must not disable cleanup.
  // This operator-managed latch is independent of the feature list, not a schema probe.
  if (schemaReady) for (const key of SAFETY_FLAGS) overrides[key] = 'true';
  if (schemaReady && !controlled.some(key => key in env) && typeof raw === 'string' && raw.length <= 4096) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Object.getPrototypeOf(parsed) === Object.prototype &&
          Object.keys(parsed).length === 2 && Object.hasOwn(parsed, 'version') &&
          Object.hasOwn(parsed, 'enabled') && parsed.version === 1 &&
          Array.isArray(parsed.enabled) && parsed.enabled.length <= admitted.length &&
          new Set(parsed.enabled).size === parsed.enabled.length &&
          parsed.enabled.every(key => admitted.includes(key))) {
        for (const key of parsed.enabled) overrides[key] = 'true';
      }
    } catch { /* malformed feature config leaves only latched safety controls on */ }
  }
  return { ...env, ...overrides };
}
