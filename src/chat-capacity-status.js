import { dailyLimit } from "./daily-limits.js";
import { parseUsdMicro } from "./credit-metering.js";
import { WORKERS_TEXT_BUDGET_COUNTER, WORKERS_TEXT_MIN_RESERVATION } from "./text-inference-budget.js";
import { LUNA_TEXT_BUDGET_COUNTER, LUNA_TEXT_MIN_RESERVATION } from "./text-provider-failover.js";

// Read-only snapshot. Never disclose other users' counters, internal costs,
// provider credentials, or promise admission from a non-atomic observation.
export async function chatCapacityStatus(env, day, remaining) {
  if (remaining <= 0) return "account_limit";
  try {
    const result = await env.DB.prepare("SELECT subject, units FROM daily_usage WHERE day = ? AND subject IN (?, ?, ?)")
      .bind(day, "global", WORKERS_TEXT_BUDGET_COUNTER, LUNA_TEXT_BUDGET_COUNTER).all();
    if (!Array.isArray(result?.results)) return "unknown";
    const counters = new Map(result.results.map(row=>[row.subject, Number(row.units)]));
    const used = subject => {
      const value = counters.get(subject) ?? 0;
      if (!Number.isSafeInteger(value) || value < 0) throw Error("invalid counter");
      return value;
    };
    if (used("global") >= dailyLimit(env,"global")) return "shared_limit";
    const insufficient = (configured, counter, floor) => {
      if (configured === undefined) return false;
      return parseUsdMicro(configured) - BigInt(used(counter)) < BigInt(floor);
    };
    const workersBlocked = insufficient(env.BOR_TEXT_AI_DAILY_USD_LIMIT, WORKERS_TEXT_BUDGET_COUNTER, WORKERS_TEXT_MIN_RESERVATION);
    const lunaEnabled = env.BOR_TEXT_BACKUP_ENABLED === "true" && Boolean(env.BOR_TEXT_BACKUP_API_KEY);
    const lunaBlocked = !lunaEnabled || insufficient(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT, LUNA_TEXT_BUDGET_COUNTER, LUNA_TEXT_MIN_RESERVATION);
    if (workersBlocked && lunaBlocked) return "shared_limit";
    // Other requests, model eligibility, provider quotas, actual prompt size
    // and retries may change admission. Do not display a guaranteed balance.
    return "not_guaranteed";
  } catch { return "unknown"; }
}
