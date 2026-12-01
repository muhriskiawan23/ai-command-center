import { searchTierPolicy } from "./search-tier-policy.js";
import { reserveTierSearch } from "./search-tier-quota.js";
import { isSearchProviderConfigured, searchExternal } from "./research.js";
import { validPublicSearchPlan, sensitiveCitationUrl } from "./web-search-v2.js";

// Initial tiered rollout only supports Guest and Free. The paid entitlement
// resolver is not yet live; do not trust a plan string from the client.
// Each admitted provider search counts toward the combined daily ceiling.
// Upstream retries are separately covered by the provider attempt reservation.
const FALLBACK = new Set([
  "tier_pool_exhausted", "tier_quota_exhausted", "provider_daily_budget_exhausted",
  "provider_empty_results", "provider_no_usable_results"
]);

export async function runTieredSearch(env, request, sessionUser, plan, { signal, onSearch, now=Date.now() }={}) {
  const mode=plan?.category==="news"?"news":"web";
  const result=(reason,provider)=>({configured:true,mode,provider,results:[],reason,diagnostics:{attempts:0}});
  if (env.BOR_WEB_SEARCH_KILL_SWITCH==="true" || env.BOR_WEB_SEARCH_MODE!=="tiered")
    return result("tier_search_disabled");
  if (signal?.aborted || request?.signal?.aborted) return result("search_cancelled");
  // plan must be produced by the server's public-query classifier, never the body.
  if (!validPublicSearchPlan(plan, 500) ||
      (plan.category==="jobs" && plan.cityOnly)) return result("query_without_search_terms");
  const policy=searchTierPolicy(sessionUser);
  const ordered=mode==="news"?["tavily","exa"]:["exa","tavily"];
  let last=result("provider_not_configured");
  for(const provider of ordered.filter(p=>policy.providers.includes(p))){
    if(signal?.aborted || request?.signal?.aborted) return result("search_cancelled");
    const selected={...env,SEARCH_PROVIDER:provider,SEARCH_SHARED_BUDGET_ENABLED:"true"};
    if(!isSearchProviderConfigured(selected)) continue;
    // No implicit budget defaults for a new routing mode.
    const raw=env["SEARCH_DAILY_ATTEMPT_LIMIT_"+provider.toUpperCase()];
    if(!/^\d+$/.test(String(raw??"")) || !Number.isSafeInteger(Number(raw)) || Number(raw)<2 ||
        Number(raw)>(provider==="exa"?30:10000)) {
      last=result("provider_daily_budget_exhausted",provider);continue;
    }
    const admission=await reserveTierSearch(env,request,sessionUser,provider,now);
    if(!admission.allowed){
      last=result(admission.reason,provider);
      // The alternate must independently pass the same account quota; a missing
      // database or entitlement rejection is terminal, never a fallback reason.
      if(FALLBACK.has(last.reason)) continue;
      return last;
    }
    if(signal?.aborted || request?.signal?.aborted){await admission.settle(0);return result("search_cancelled",provider);}
    onSearch?.(provider==="exa"?"Exa":"Tavily");
    last=await searchExternal(plan.query,mode,selected,{now,signal:signal||request?.signal});
    await admission.settle(last.diagnostics?.attempts);
    // Never display or pass signed/credential-bearing search-result URLs to the model.
    const safeResults=last.results.filter(item=>{
      if(!item.url) return !item.ok;
      try { return !sensitiveCitationUrl(new URL(item.url)); } catch { return false; }
    });
    if(safeResults.length!==last.results.length){
      last={...last,results:safeResults};
      if(!safeResults.some(item=>item.ok)) return {...last,reason:"provider_invalid_response"};
    }
    if(last.results.some(item=>item.ok)) return last;
    // No fallback on authentication, permissions, provider 429/402, invalid
    // response, moderation/rejection, or unavailable shared budget.
    if(!FALLBACK.has(last.reason)) return last;
  }
  return last;
}
