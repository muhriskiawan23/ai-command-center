import { targetSearchPackage } from "../evaluation/web-search-package-policy.js";

// Optional logical search-turn quota. Existing provider admission, cost and
// eligibility checks remain authoritative; this is an additional restriction.
export function searchTurnLimit(env, scope) {
  if (scope !== 'user' && scope !== 'guest') return 0;
  const raw = env[`BOR_SEARCH_TURN_DAILY_LIMIT_${scope.toUpperCase()}`];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0 || n > 1000) return 0;
  if (env.BOR_WEB_SEARCH_MODE === 'tiered') {
    // No commercial entitlement authority is connected yet. Never accept a client plan.
    if (env.BOR_TIERED_SEARCH_ENABLED !== 'true') return 0;
    return Math.min(n, targetSearchPackage(scope === 'guest' ? 'guest' : 'free').dailyTurns);
  }
  return n;
}
export function searchTurnSubject(identity) { return `feature:web-search:${identity}`; }
export function separateSearchQuota(env) { return env.BOR_SEPARATE_WEB_SEARCH_QUOTA === 'true'; }
export function searchAccountUnits(env, total, legacySearchCharge) {
  return separateSearchQuota(env) && legacySearchCharge === 1 && Number.isSafeInteger(total) && total > 1 ? total - 1 : total;
}
// Charge a logical attempt before entering either provider path. Do not refund
// after dispatch or uncertain DB/provider failures: provider may have billed it.
export async function reserveSearchTurn(env, usage, user, path, consumeUsage) {
  if (path === 'tiered' && (!separateSearchQuota(env) || env.BOR_TIERED_SEARCH_ENABLED !== 'true' || env.BOR_WEB_SEARCH_MODE !== 'tiered' || env.BOR_WEB_SEARCH_KILL_SWITCH === 'true')) return false;
  if (!separateSearchQuota(env)) return true;
  if (path !== 'legacy' && path !== 'v2' && path !== 'tiered') return false;
  // Legacy shared budget is opt-in; require it when separating quota.
  if ((path === 'legacy' || path === 'tiered') && env.SEARCH_SHARED_BUDGET_ENABLED !== 'true') return false;
  const scope = user ? 'user' : 'guest';
  const identity = usage?.identitySubject;
  const limit = searchTurnLimit(env, scope);
  if (!env.DB?.prepare || typeof usage?.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(usage.day) || typeof identity !== 'string' || !identity.startsWith(scope + ':') || identity.length <= scope.length + 1 || !limit) return false;
  if (user && identity !== `user:${user.id}`) return false;
  if (!user && path === 'v2') return false;
  try { return await consumeUsage(env, usage.day, searchTurnSubject(identity), 1, limit) !== null; }
  catch { return false; }
}
