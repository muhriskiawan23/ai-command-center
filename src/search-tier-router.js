import { targetSearchPackage } from "../evaluation/web-search-package-policy.js";
import { consumeUsage, refundUsage } from "./daily-limits.js";
import { reserveSearchTurn, searchTurnLimit, searchTurnSubject, separateSearchQuota } from "./web-search-turn-quota.js";
import { isSearchProviderConfigured, searchExternal } from "./research.js";
import { validPublicSearchPlan, sensitiveCitationUrl, runWebSearchV2, webSearchPilotAllowed, searchV2Configured } from "./web-search-v2.js";

// Candidate only. No commercial entitlement, provider access or budget expansion.
// Use the verified identity already admitted by the chat handler.
const FALLBACK = new Set(["provider_daily_budget_exhausted","provider_empty_results","provider_no_usable_results","tier_pool_exhausted","exa_personal_quota_exhausted","provider_not_configured"]);
const ATTEMPTS = 2;
// Independent logical Exa searches, not upstream retry attempts. Paid plans
// remain unavailable until a verified entitlement resolver exists.
export function exaPersonalLimit(scope) { return scope === "guest" ? 1 : scope === "user" ? 3 : 0; }
export function exaPersonalSubject(identity) { return "feature:web-search:exa-personal:" + identity; }
// Only a proven local capacity refusal may release a personal search turn.
// Never release a turn after a dispatched or uncertain provider attempt.
const LOCAL_CAPACITY = new Set(["provider_daily_budget_exhausted","tier_pool_exhausted"]);
async function releaseUnsentTurn(env, usage) {
  return refundUsage(env, usage.day, [{subject:searchTurnSubject(usage.identitySubject),units:1}]);
}
export function tieredSearchEnabled(env) {
  return env.BOR_WEB_SEARCH_MODE === "tiered" && env.BOR_TIERED_SEARCH_ENABLED === "true" &&
    env.BOR_WEB_SEARCH_KILL_SWITCH !== "true" && separateSearchQuota(env) &&
    env.SEARCH_SHARED_BUDGET_ENABLED === "true";
}
function attemptLimit(env, provider) {
  const raw = env["SEARCH_DAILY_ATTEMPT_LIMIT_" + provider.toUpperCase()];
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= ATTEMPTS && n <= (provider === "exa" ? 30 : 10000) ? n : 0;
}
export async function runTieredSearch(env, usage, sessionUser, plan, {signal,onSearch,now=Date.now()}={}) {
  const mode = plan?.category === "news" ? "news" : "web";
  const empty = (reason,provider) => ({ configured:true, mode, provider, results:[], reason, diagnostics:{attempts:0} });
  if (!tieredSearchEnabled(env)) return empty("tier_search_disabled");
  if (!validPublicSearchPlan(plan,500) || (plan.category === "jobs" && plan.cityOnly))
    return empty("query_without_search_terms");
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime()) || usage?.day !== new Date(now).toISOString().slice(0,10))
    return empty("tier_quota_unavailable");
  if (signal?.aborted) return empty("search_cancelled");
  const tier = sessionUser ? "free" : "guest";
  const policy = targetSearchPackage(tier);
  // There is no live paid entitlement resolver. Never promote via input.
  const order = mode === "news" ? ["tavily","exa"] : ["exa","tavily"];
  const openAiFallbackEligible = env.BOR_WEB_SEARCH_OPENAI_TIER_FALLBACK_ENABLED === "true" &&
    env.BOR_WEB_SEARCH_KILL_SWITCH !== "true" && Boolean(sessionUser?.id) &&
    webSearchPilotAllowed(env, sessionUser.id) &&
    searchV2Configured(env, false, { tieredFallback: true });
  const candidates = order.filter(provider => policy.providers.includes(provider))
    .map(provider => ({provider, selected:{...env,SEARCH_PROVIDER:provider}, limit:attemptLimit(env,provider)}))
    .filter(({selected,limit}) => limit && isSearchProviderConfigured(selected));
  if (!candidates.length && !openAiFallbackEligible) return empty("provider_not_configured");
  // One logical charge for this user turn, even if two providers are tried.
  // All upstream attempts still require separate provider budget reservations.
  if (!searchTurnLimit(env,sessionUser?"user":"guest") ||
      !await reserveSearchTurn(env,usage,sessionUser,"tiered",consumeUsage))
    return empty("tier_quota_exhausted");
  let last = empty("provider_not_configured");
  let onlyLocalCapacityRefusals = true;
  for (const {provider,selected,limit} of candidates) {
    if (signal?.aborted) return empty("search_cancelled",provider);
    let pool, personal;
    if (provider === "exa") {
      pool = "feature:web-search:exa-pool:" + tier;
      const guestCap = Math.floor(limit / 3);
      const cap = tier === "guest" ? guestCap : limit - guestCap;
      if (cap < ATTEMPTS) { last = empty("tier_pool_exhausted",provider); continue; }
      try {
        if (await consumeUsage(env,usage.day,pool,ATTEMPTS,cap) === null) {
          last = empty("tier_pool_exhausted",provider); continue;
        }
      } catch { return empty("tier_quota_unavailable",provider); }
      const key = exaPersonalSubject(usage.identitySubject);
      try {
        if (await consumeUsage(env,usage.day,key,1,exaPersonalLimit(sessionUser ? "user" : "guest")) === null) {
          if (!await refundUsage(env,usage.day,[{subject:pool,units:ATTEMPTS}])) return empty("tier_quota_unavailable",provider);
          last = empty("exa_personal_quota_exhausted",provider);
          continue;
        }
        personal = key;
      } catch { return empty("tier_quota_unavailable",provider); }
    }
    if (signal?.aborted) {
      if (pool) await refundUsage(env,usage.day,[{subject:pool,units:ATTEMPTS}]);
      if (personal) await refundUsage(env,usage.day,[{subject:personal,units:1}]);
      return empty("search_cancelled",provider);
    }
    onSearch?.(provider === "exa" ? "Exa" : "Tavily");
    // Do not supply options.fetcher: that is the legacy test-only escape from
    // provider accounting. Tests inject the environment transport instead.
    try { last = await searchExternal(plan.query,mode,selected,{now,signal}); }
    catch { return empty("provider_error",provider); }
    const attempts = last.diagnostics?.attempts;
    if (attempts !== 0 || !LOCAL_CAPACITY.has(last.reason)) onlyLocalCapacityRefusals = false;
    if (pool && Number.isInteger(attempts) && attempts >= 0 && attempts < ATTEMPTS)
      await refundUsage(env,usage.day,[{subject:pool,units:ATTEMPTS-attempts}]);
    if (personal && attempts === 0 && LOCAL_CAPACITY.has(last.reason) &&
        !await refundUsage(env,usage.day,[{subject:personal,units:1}])) return empty("tier_quota_unavailable",provider);
    if (signal?.aborted) return empty("search_cancelled",provider);
    const results = (last.results || []).filter(item=>{
      if (!item.url) return !item.ok;
      try { return !sensitiveCitationUrl(new URL(item.url)); } catch { return false; }
    });
    if (results.length !== last.results.length) {
      last={...last,results};
      if (!results.some(item=>item.ok)) return {...last,reason:"provider_invalid_response"};
    }
    if (last.results.some(item=>item.ok)) return last;
    // Never retry via a different provider on upstream auth, permission,
    // rate-limit, moderation, malformed response or uncertain DB failure.
    if (!FALLBACK.has(last.reason)) return last;
  }
  // OpenAI is a separate, explicitly armed owner-pilot fallback. It is not a
  // Basic/Pro entitlement: paid tiers remain closed until a trusted billing
  // entitlement resolver exists. V2 reserves its own per-user and shared cost.
  if (openAiFallbackEligible && !signal?.aborted && FALLBACK.has(last.reason)) {
    let dispatched = false;
    const openAi = await runWebSearchV2(env, plan, {
      allowGoogle: false, signal, now, userId: sessionUser.id, singleOpenAiAttempt: true,
      tieredFallback: true,
      onSearch: provider => { dispatched = true; onSearch?.(provider); }
    });
    if (dispatched) onlyLocalCapacityRefusals = false;
    if (openAi?.provider === "OpenAI" && openAi.links?.length) {
      const results = openAi.links.map(link => ({
        title: link.title, url: link.url, content: openAi.text,
        highlights: [openAi.text], ok: true, provider: "openai"
      }));
      return { configured:true, mode, provider:"openai", results, reason:"", diagnostics:{attempts:1},
        corroborated:openAi.corroborated, publishers:openAi.publishers, partial:Boolean(openAi.partial) };
    }
  }
  if (onlyLocalCapacityRefusals && (LOCAL_CAPACITY.has(last.reason) || last.reason === "exa_personal_quota_exhausted")) {
    if (!await releaseUnsentTurn(env, usage)) return empty("tier_quota_unavailable");
    if (last.reason === "exa_personal_quota_exhausted") return empty("tier_quota_exhausted",last.provider);
    return {...last, reason:"provider_capacity_unavailable", diagnostics:{...last.diagnostics, attempts:0, personalTurnReleased:true}};
  }
  return last;
}
