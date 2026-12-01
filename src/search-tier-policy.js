// Candidate policy only. Wire to verified server sessions and durable admission
// before enabling. Never pass client-supplied plan or billing-shadow status.
// Owner-approved combined daily ceilings; not a guarantee of provider capacity.
// Provider-specific cost limits, durable per-tier and global admission still apply.
const RULES = Object.freeze({
  guest: Object.freeze({ providers: Object.freeze(["exa"]), dailySearches: 3 }),
  free: Object.freeze({ providers: Object.freeze(["exa", "tavily"]), dailySearches: 10 }),
  basic: Object.freeze({ providers: Object.freeze(["tavily", "openai", "google"]), dailySearches: 30 }),
  pro: Object.freeze({ providers: Object.freeze(["tavily", "openai", "google"]), dailySearches: 100 })
});

// Inputs are exclusively trusted server-side data. Until a real entitlement
// resolver is integrated, callers must omit verifiedPaidPlan; shadow accounts
// cannot grant paid access. Unknown or expired entitlements remain Free.
export function searchTierPolicy(sessionUser, verifiedPaidPlan) {
  const signedIn = typeof sessionUser?.id === "string" && Boolean(sessionUser.id.trim());
  const tier = !signedIn ? "guest" :
    verifiedPaidPlan === "basic" || verifiedPaidPlan === "pro" ? verifiedPaidPlan : "free";
  return { tier, ...RULES[tier] };
}

// Non-borrowable attempt pools protect authenticated Free accounts from
// anonymous traffic. They are within, never additional to, the Exa global cap.
// Count all actual upstream attempts including retries; reserve worst case.
export function exaTierAttemptCaps(globalCap) {
  if (!Number.isInteger(globalCap) || globalCap < 0 || globalCap > 30) {
    return { guest: 0, free: 0 };
  }
  const guest = Math.floor(globalCap / 3);
  return { guest, free: globalCap - guest };
}

export function searchProviderAllowed(policy, provider) {
  return Boolean(RULES[policy?.tier]?.providers.includes(provider));
}
