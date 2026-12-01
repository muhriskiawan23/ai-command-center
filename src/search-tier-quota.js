import { sha256Hex } from "./http.js";
import { searchTierPolicy, searchProviderAllowed, exaTierAttemptCaps } from "./search-tier-policy.js";

// Durable candidate admission using the existing UTC daily_usage table.
// Does not replace the upstream provider's own global budget or eligibility.
// No client-supplied plan, subject, or allowance is accepted. No paid entitlement
// is granted here until the commercial entitlement resolver exists.
const EXA_RESERVED_ATTEMPTS = 2;

export async function reserveTierSearch(env, request, sessionUser, provider, now = Date.now()) {
  const policy = searchTierPolicy(sessionUser);
  if (!searchProviderAllowed(policy, provider)) return { allowed:false, reason:"tier_provider_forbidden" };
  if (!env.DB?.prepare || typeof env.USAGE_SALT !== "string" || env.USAGE_SALT.length < 16 ||
      !Number.isFinite(now)) return { allowed:false, reason:"tier_quota_unavailable" };
  const client = policy.tier === "guest" ? request?.headers?.get("CF-Connecting-IP") : sessionUser.id;
  if (typeof client !== "string" || !client.trim()) return { allowed:false, reason:"tier_quota_unavailable" };
  const day = new Date(now).toISOString().slice(0,10);
  const subject = "search:subject:" + await sha256Hex(JSON.stringify(["bor-search-quota-v1",day,policy.tier,client,env.USAGE_SALT]));
  const pool = "search:exa:pool:" + policy.tier;
  const exa = provider === "exa";
  const limit = exa ? exaTierAttemptCaps(Number(env.SEARCH_DAILY_ATTEMPT_LIMIT_EXA))[policy.tier] : 0;
  if (exa && limit < EXA_RESERVED_ATTEMPTS) return { allowed:false, reason:"tier_pool_exhausted" };
  try {
    // Materialize the eligibility check before inserting either counter. A
    // single SQLite statement charges both or neither, across concurrent isolates.
    const result = await env.DB.prepare(`
      WITH admission AS MATERIALIZED (
        SELECT 1 AS allowed WHERE
          COALESCE((SELECT units FROM daily_usage WHERE day=?1 AND subject=?2),0)+1<=?3
          AND (?4=0 OR COALESCE((SELECT units FROM daily_usage WHERE day=?1 AND subject=?5),0)+?4<=?6)
      )
      INSERT INTO daily_usage(day,subject,units,updated_at)
      SELECT ?1,?2,1,?7 FROM admission
      UNION ALL
      SELECT ?1,?5,?4,?7 FROM admission WHERE ?4>0
      ON CONFLICT(day,subject) DO UPDATE SET units=daily_usage.units+excluded.units,updated_at=excluded.updated_at
      RETURNING subject
    `).bind(day,subject,policy.dailySearches,exa?EXA_RESERVED_ATTEMPTS:0,pool,limit,Math.floor(now/1000)).all();
    if (!result.results?.some(row=>row.subject===subject)) return {allowed:false,reason:"tier_quota_exhausted"};
    let settled=false;
    return {allowed:true,tier:policy.tier, async settle(attempts) {
      // Conservative on crash, uncertain upstream results or duplicate settlement.
      // Never refund a consumed logical user search here.
      if (settled || !exa || !Number.isInteger(attempts) || attempts<0 || attempts>EXA_RESERVED_ATTEMPTS) return;
      settled=true;
      const refund=EXA_RESERVED_ATTEMPTS-attempts;
      if (!refund) return;
      try {
        await env.DB.prepare("UPDATE daily_usage SET units=units-? WHERE day=? AND subject=? AND units>=?")
          .bind(refund,day,pool,refund).run();
      } catch { /* retain reservation on failure */ }
    }};
  } catch {
    return {allowed:false,reason:"tier_quota_unavailable"};
  }
}
