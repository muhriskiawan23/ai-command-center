import {resolveDokuProductionProfile} from '../doku-production-profile.js';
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
// Version 2 admits only the bounded D1 review tick in addition to Phase One.
// No external task execution, retention deletion, commercial or Forge activation.
export const REVIEW_TICK_FLAG = 'BOR_CORE_AUTOMATION_TICK_ENABLED';
const admittedV2 = [...admitted, REVIEW_TICK_FLAG];
// Version 4 is a separately reviewed, owner-only Chat pilot. The existing
// global durable admission flag stays deferred. An operator schema latch
// survives feature rollback so previously claimed owner requests cannot replay
// through legacy Chat. Never accept raw overrides of either derived flag.
export const DISPATCH_CHAT_FLAG = 'BOR_CORE_DISPATCH_CHAT_ENABLED';
export const DISPATCH_AGENT_FLAG = 'BOR_CORE_DISPATCH_AGENT_ENABLED';
export const DISPATCH_CHAT_SCHEMA_BINDING = 'BOR_CORE_DISPATCH_CHAT_SCHEMA_READY';
export const DISPATCH_CHAT_SCHEMA_VERSION = 'dispatcher-chat-v1';
export const DISPATCH_CHAT_OWNER_DURABLE = 'BOR_CORE_DISPATCH_CHAT_OWNER_DURABLE';
const admittedV4 = [...admittedV2, DISPATCH_CHAT_FLAG, DISPATCH_AGENT_FLAG];
const allFlags = [...admitted, ...SAFETY_FLAGS, ...DEFERRED_FLAGS, DISPATCH_CHAT_FLAG, DISPATCH_AGENT_FLAG, DISPATCH_CHAT_OWNER_DURABLE];
// Internal derived budget selection; never accepted as a direct compact input.
export const SINGLE_ATTEMPT_FLAG = 'BOR_CORE_AUTOMATION_SINGLE_ATTEMPT';
const controlled = [...allFlags, SINGLE_ATTEMPT_FLAG, 'DANA_COMMERCIAL_MODE'];
export const INITIAL_COMPACT_RELEASE_CONFIG = '{"version":1,"enabled":[]}';
// V5 wraps an otherwise unchanged v1-v4 core profile with one reminder mode.
// No new physical binding, arbitrary keys, model dispatch or quota changes.
export const REMINDER_UI_FLAG = 'BOR_USER_REMINDERS_ENABLED';
export const REMINDER_TICK_FLAG = 'BOR_USER_REMINDER_TICK_ENABLED';

// Versioned compact Free production quota profile. The binding identifies the
// configuration format; the owner-approved file allowance is now 20/day.
// All other quota values and the fail-closed binding rules remain unchanged.
// Do not broaden the allowlist to credentials, bindings or feature switches.
export const FREE_QUOTA_BINDING = 'BOR_FREE_QUOTA_PROFILE';
export const FREE_QUOTA_VERSION = 'free-quota-v1';
export const FREE_QUOTA_VALUES = Object.freeze({
  BOR_FILE_DAILY_LIMIT_USER: '20',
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
  env = resolveFreeQuotaEnv(resolveDokuProductionProfile(env));
  if (!(COMPACT_RELEASE_BINDING in env) && !(CLEANUP_SCHEMA_BINDING in env)) return env;
  const raw = env[COMPACT_RELEASE_BINDING];
  const schemaReady = env[CLEANUP_SCHEMA_BINDING] === CLEANUP_SCHEMA_VERSION;
  const dispatcherReady = schemaReady && env[DISPATCH_CHAT_SCHEMA_BINDING] === DISPATCH_CHAT_SCHEMA_VERSION &&
    typeof env.BOR_FEEDBACK_REPORT_OWNER_ID === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(env.BOR_FEEDBACK_REPORT_OWNER_ID);
  const overrides = Object.fromEntries(allFlags.map(key => [key, 'false']));
  overrides.DANA_COMMERCIAL_MODE = 'disabled';
  overrides[SINGLE_ATTEMPT_FLAG] = 'false';
  overrides[REMINDER_UI_FLAG] = 'false';
  overrides[REMINDER_TICK_FLAG] = 'false';
  // Once the paired schema is installed, feature rollback must not disable cleanup.
  // This operator-managed latch is independent of the feature list, not a schema probe.
  if (schemaReady) for (const key of SAFETY_FLAGS) overrides[key] = 'true';
  if (dispatcherReady) overrides[DISPATCH_CHAT_OWNER_DURABLE] = 'true';
  if (schemaReady && !controlled.some(key => key in env) && typeof raw === 'string' && raw.length <= 4096) {
    try {
      let envelope = JSON.parse(raw), ownerAutomation = null;
      // V6 wraps the exact previous profile, with a single owner-only policy.
      if (envelope?.version === 6 && Object.getPrototypeOf(envelope) === Object.prototype &&
          Object.keys(envelope).length === 3 && Object.hasOwn(envelope,'base') && Object.hasOwn(envelope,'automation')) {
        ownerAutomation = envelope.automation;
        envelope = envelope.base;
      }
      let parsed = envelope, reminderMode = 'off';
      // The inner profile goes through precisely the original validator and
      // retains its version-specific semantics, including review attempt caps.
      if (envelope?.version === 5 && Object.getPrototypeOf(envelope) === Object.prototype &&
          Object.keys(envelope).length === 3 && Object.hasOwn(envelope,'base') &&
          Object.hasOwn(envelope,'reminders')) {
        parsed = envelope.base;
        if (['armed','enabled'].includes(envelope.reminders) &&
            !(REMINDER_UI_FLAG in env) && !(REMINDER_TICK_FLAG in env)) reminderMode = envelope.reminders;
      }
      const allowlist = parsed?.version === 4 && dispatcherReady ? admittedV4 : parsed?.version >= 2 ? admittedV2 : admitted;
      if (parsed && Object.getPrototypeOf(parsed) === Object.prototype &&
          Object.keys(parsed).length === 2 && Object.hasOwn(parsed, 'version') &&
          Object.hasOwn(parsed, 'enabled') && ([1, 2, 3].includes(parsed.version) || (parsed.version === 4 && dispatcherReady)) &&
          Array.isArray(parsed.enabled) && parsed.enabled.length <= allowlist.length &&
          new Set(parsed.enabled).size === parsed.enabled.length &&
          parsed.enabled.every(key => allowlist.includes(key)) &&
          (!parsed.enabled.includes(REVIEW_TICK_FLAG) || parsed.enabled.includes('BOR_CORE_AUTOMATIONS_ENABLED'))) {
        for (const key of parsed.enabled) overrides[key] = 'true';
        // v3 preserves the v2 allowlist but caps eligible attempts at one.
        if (parsed.version >= 3 && parsed.enabled.includes(REVIEW_TICK_FLAG)) overrides[SINGLE_ATTEMPT_FLAG] = 'true';
        if (reminderMode !== 'off') overrides[REMINDER_TICK_FLAG] = 'true';
        if (reminderMode === 'enabled') overrides[REMINDER_UI_FLAG] = 'true';
        if (ownerAutomation)
          overrides.BOR_AI_JOBS_OWNER_CONFIG = 'BOR_AI_JOBS_OWNER_CONFIG' in env ? 'invalid' : JSON.stringify(ownerAutomation);
      }
    } catch { /* malformed feature config leaves only latched safety controls on */ }
  }
  return { ...env, ...overrides };
}

// Call only with a request-authenticated session. This does not authorize any
// provider operation, and leaves the general production configuration off.
export function scopeDispatcherChatAdmission(env,user) {
  if (env[DISPATCH_CHAT_OWNER_DURABLE] !== 'true' ||
      !user || user.id !== env.BOR_FEEDBACK_REPORT_OWNER_ID) return env;
  return {...env, BOR_CORE_DURABLE_CHAT_ADMISSION: 'true'};
}

