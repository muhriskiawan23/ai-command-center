// Offline target policy for the owner-approved Web Search packages.
// This file is NOT imported by the Worker. It grants no entitlements,
// opens no provider connections, and changes no production configuration.
const packages = Object.freeze({
  guest: Object.freeze({ dailyTurns: 3, providers: Object.freeze(["exa"]) }),
  free: Object.freeze({ dailyTurns: 10, providers: Object.freeze(["exa", "tavily"]) }),
  basic: Object.freeze({ dailyTurns: 30, providers: Object.freeze(["tavily", "openai", "google"]) }),
  pro: Object.freeze({ dailyTurns: 100, providers: Object.freeze(["tavily", "openai", "google"]) })
});

export function targetSearchPackage(tier) {
  return typeof tier === "string" && Object.hasOwn(packages, tier) ? packages[tier] : null;
}

// Evaluation only: authenticated status and verified plan must eventually be
// established by trusted server-side authorization, NOT request fields.
// The current billing shadow is explicitly not a paid entitlement authority.
export function evaluateSearchPackage({ authenticated = false, verifiedPlan = null, paidEntitlementsEnabled = false } = {}) {
  if (authenticated !== true && authenticated !== false) return null;
  if (!authenticated) return verifiedPlan === null ? "guest" : null;
  if (verifiedPlan === null || verifiedPlan === "free") return "free";
  if (paidEntitlementsEnabled === true && (verifiedPlan === "basic" || verifiedPlan === "pro")) return verifiedPlan;
  return null;
}

// A logical user turn is shared across providers; retries and fallback still
// require their own existing provider budget/cost/eligibility reservations.
export function evaluateSearchTurn({ tier, provider, used, providerEligible, providerBudgetAvailable, globalBudgetAvailable } = {}) {
  const policy = targetSearchPackage(tier);
  if (!policy || !Number.isSafeInteger(used) || used < 0) return false;
  return used < policy.dailyTurns &&
    policy.providers.includes(provider) &&
    providerEligible === true && providerBudgetAvailable === true && globalBudgetAvailable === true;
}
export function searchQuotaUtcDay(now) {
  if (!Number.isSafeInteger(now)) return null;
  const date = new Date(now);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}
