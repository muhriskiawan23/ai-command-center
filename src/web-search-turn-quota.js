// Optional logical search-turn quota. Existing provider admission, cost and
// eligibility checks remain authoritative; this is an additional restriction.
export function searchTurnLimit(env, scope) {
  if (scope !== 'user' && scope !== 'guest') return 0;
  const raw = env[`BOR_SEARCH_TURN_DAILY_LIMIT_${scope.toUpperCase()}`];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 && n <= 1000 ? n : 0;
}
export function searchTurnSubject(identity) { return `feature:web-search:${identity}`; }
export function separateSearchQuota(env) { return env.BOR_SEPARATE_WEB_SEARCH_QUOTA === 'true'; }
export function searchAccountUnits(env, total, legacySearchCharge) {
  return separateSearchQuota(env) && legacySearchCharge === 1 && Number.isSafeInteger(total) && total > 1 ? total - 1 : total;
}
// Charge a logical attempt before entering either provider path. Do not refund
// after dispatch or uncertain DB/provider failures: provider may have billed it.
export async function reserveSearchTurn(env, usage, user, path, consumeUsage) {
  if (!separateSearchQuota(env)) return true;
  if (path !== 'legacy' && path !== 'v2') return false;
  // Legacy shared budget is opt-in; require it when separating quota.
  if (path === 'legacy' && env.SEARCH_SHARED_BUDGET_ENABLED !== 'true') return false;
  const scope = user ? 'user' : 'guest';
  const identity = usage?.identitySubject;
  const limit = searchTurnLimit(env, scope);
  if (!env.DB?.prepare || typeof usage?.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(usage.day) || typeof identity !== 'string' || !identity.startsWith(scope + ':') || identity.length <= scope.length + 1 || !limit) return false;
  if (user && identity !== `user:${user.id}`) return false;
  if (!user && path === 'v2') return false;
  try { return await consumeUsage(env, usage.day, searchTurnSubject(identity), 1, limit) !== null; }
  catch { return false; }
}
