import { safeError } from "./safe-error.js";
import { searchAccountUnits } from "./web-search-turn-quota.js";
import { json, sha256Hex } from "./http.js";
import { sweepHistoricalUsage } from "./core/usage-cleanup.js";

// ---- Daily usage limits (cost protection) -------------------------------------------------------------
// Units per UTC day. A normal message costs 1; a multi-agent request (several model calls) costs MULTI_AGENT_UNITS.
// Defaults can be overridden with the env vars DAILY_LIMIT_GUEST / DAILY_LIMIT_USER / DAILY_LIMIT_GLOBAL.
export const DAILY_LIMIT_DEFAULTS = { guest: 15, user: 150, global: 1500 };
export const MULTI_AGENT_UNITS = 3;

export function dailyLimit(env, scope) {
  const configured = Number(env[`DAILY_LIMIT_${scope.toUpperCase()}`]);
  return Number.isInteger(configured) && configured > 0 ? configured : DAILY_LIMIT_DEFAULTS[scope];
}
export function usageDay(now = new Date()) { return now.toISOString().slice(0, 10); }
export function secondsUntilNextUtcDay(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

// Atomic check-and-consume: the counter only moves if it stays within the limit. Returns the new total, or null if refused.
export async function consumeUsage(env, day, subject, units, limit) {
  if (units > limit) return null;
  const row = await env.DB.prepare(
    "INSERT INTO daily_usage (day, subject, units, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(day, subject) DO UPDATE SET units = daily_usage.units + excluded.units, updated_at = excluded.updated_at " +
    "WHERE daily_usage.units + excluded.units <= ? RETURNING units"
  ).bind(day, subject, units, Math.floor(Date.now() / 1000), limit).first();
  return row ? Number(row.units) : null;
}
// Shared, audited refund writer. Callers that promise a refund to the user
// must require a confirmed affected row; legacy callers retain best-effort behavior.
export async function refundUsage(env, day, charges) {
  let confirmed = true;
  for (const charge of charges) {
    try {
      const result = await env.DB.prepare("UPDATE daily_usage SET units = MAX(units - ?, 0) WHERE day = ? AND subject = ?").bind(charge.units, day, charge.subject).run();
      if (result?.success === false || result?.meta?.changes !== 1) confirmed = false;
    } catch (error) {
      confirmed = false;
      console.error("Usage refund failed:", safeError(error));
    }
  }
  return confirmed;
}

export function limitResponse(scope, limit) {
  const reset = "Reset otomatis pukul 07.00 WIB.";
  const message = scope === "guest"
    ? `Batas harian tamu tercapai (${limit} pesan). Masuk dengan Google untuk batas lebih besar, atau coba lagi besok. ${reset}`
    : scope === "user"
      ? `Batas harian akun tercapai (${limit} pesan). ${reset}`
      : "Layanan sedang mencapai batas pemakaian harian. Silakan coba lagi besok.";
  return json({ error: message, code: "daily_limit", scope }, 429, { "Retry-After": String(secondsUntilNextUtcDay()) });
}

// Cleanup is not a settlement or a refund. Core reservation metadata pins the
// original day even after financial settlement while the task remains readable.
// Exact account pins are written atomically with new Core reservations. Legacy
// reservations without a pin keep the conservative original-day namespace.
// Missing/invalid schema evidence must skip cleanup, not assume no reservations.
async function cleanupHistoricalUsage(env, cutoff) {
  if (env.BOR_CORE_BOUNDED_USAGE_CLEANUP === "true") return sweepHistoricalUsage(env.DB, cutoff);
  const schema = await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?")
    .bind("core_task_budget_reservations").first();
  if (schema !== null && schema?.name !== "core_task_budget_reservations") throw Error("usage_retention_schema_unavailable");
  const counter = "provider:openai:backup:text:global:micro-usd";
  const pool = counter + ":pool:user";
  const pins = schema === null ? null : await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?")
    .bind("core_task_budget_account_pins").first();
  if (pins !== null && pins?.name !== "core_task_budget_account_pins") throw Error("usage_retention_schema_unavailable");
  // Resolve legacy days once per cleanup, rather than scanning every same-day
  // reservation for every account counter. Exact pins use the account index.
  // CASE keeps unrelated counters off the more expensive account lookup.
  const legacyDays = pins === null ? "" : `WITH legacy_days AS MATERIALIZED (
    SELECT DISTINCT r.day FROM core_task_budget_reservations r
    LEFT JOIN core_task_budget_account_pins p ON p.operation_key=r.operation_key
    WHERE r.day < ? AND p.operation_key IS NULL
  )`;
  const dayExists = "EXISTS (SELECT 1 FROM core_task_budget_reservations r WHERE r.day=u.day)";
  const accountExists = pins === null ? dayExists : `(EXISTS (SELECT 1 FROM legacy_days l WHERE l.day=u.day)
    OR EXISTS (SELECT 1 FROM core_task_budget_account_pins p
      JOIN core_task_budget_reservations r ON r.operation_key=p.operation_key
      WHERE p.account_subject=u.subject AND r.day=u.day))`;
  // Legacy schema keeps its existing cleanup behavior. Core limits writes,
  // not the number of historical rows scanned or the D1 CPU budget.
  const predicate = schema === null ? "day < ?" : `(day,subject) IN (
    ${legacyDays}
    SELECT u.day,u.subject FROM daily_usage u WHERE u.day < ?
    AND NOT CASE
      WHEN EXISTS (SELECT 1 FROM core_task_budget_reservations r WHERE r.receipt_marker=u.subject AND r.day=u.day) THEN 1
      WHEN u.subject IN (?,?) THEN ${dayExists}
      WHEN u.subject GLOB ? THEN ${accountExists}
      ELSE 0
    END
    ORDER BY u.day,u.subject LIMIT 128
  )`;
  const args = schema === null ? [cutoff] : [...(pins === null ? [] : [cutoff]),cutoff,counter,pool,pool+":account:*"];
  await env.DB.prepare("DELETE FROM daily_usage WHERE " + predicate).bind(...args).run();
}

// Returns { ok:true, day, charges } or { ok:false, response }. Without a DB binding limits are skipped (local/dev).
export async function enforceDailyLimits(env, request, user, units, guestSession = null, attachmentFeature = null, legacySearchCharge = 0) {
  if (!env.DB?.prepare) {
    if (env.BOR_REQUIRE_USAGE_BINDINGS === "true") {
      return { ok: false, response: json({ error: "Layanan pembatasan pemakaian belum siap. Silakan coba lagi nanti." }, 503) };
    }
    // Local development and explicit fixtures may intentionally omit D1.
    return { ok: true, day: null, charges: [] };
  }
  const day = usageDay();
  // Keep successful partial charges visible to every error path so they can be refunded.
  const charges = [];
  try {
    const scope = user ? "user" : "guest";
    const subject = user
      ? `user:${user.id}`
      : guestSession?.subject || "guest:" + (await sha256Hex(`${day}|${request.headers.get("CF-Connecting-IP") || "unknown-client"}|${env.USAGE_SALT || ""}`)).slice(0, 32);
    const subjectLimit = dailyLimit(env, scope);
    const accountUnits = user && env.BOR_FREE_FEATURE_ISOLATION === "true" ? 1 : searchAccountUnits(env, units, legacySearchCharge);
    if (attachmentFeature === "reasoning") {
      // Separate Free reasoning admission, with the full weighted global charge.
      // Do not accept this mode unless it was selected server-side and opted in.
      if (!user || env.BOR_FREE_FEATURE_ISOLATION !== "true" || env.BOR_SEPARATE_MULTI_AGENT_QUOTA !== "true" || units < MULTI_AGENT_UNITS)
        return {ok:false,response:json({error:"Kuota reasoning tidak tersedia."},503)};
      const feature=multiAgentSubject(subject);
      const limit=multiAgentDailyLimit(env,scope);
      if (await consumeUsage(env,day,feature,1,limit)===null)
        return {ok:false,reasoningLimit:true,response:json({error:"Batas reasoning harian tercapai.",code:"reasoning_daily_limit"},429,{"Retry-After":String(secondsUntilNextUtcDay())})};
      charges.push({subject:feature,units:1});
    } else if (attachmentFeature === "files" || attachmentFeature === "files+vision") {
      const feature = fileQuotaSubject(subject);
      const limit = fileDailyLimit(env, scope);
      if (await consumeUsage(env, day, feature, 1, limit) === null)
        return {ok:false,response:json({error:"Batas analisis file tercapai. Chat tanpa lampiran tetap mengikuti kuota chat standar.",code:"file_daily_limit"},429,{"Retry-After":String(secondsUntilNextUtcDay())})};
      charges.push({subject:feature,units:1});
    } else if (attachmentFeature !== "vision") {
      if (await consumeUsage(env, day, subject, accountUnits, subjectLimit) === null) return { ok: false, response: limitResponse(scope, subjectLimit) };
      charges.push({ subject, units: accountUnits });
    }
    // Vision has its own existing atomic per-subject quota, reserved by
    // the web chat route before inference. Global and network units remain weighted.
    if (!user && guestSession) {
      if (await consumeUsage(env, day, guestSession.networkSubject, units, guestSession.networkLimit) === null) {
        await refundUsage(env, day, charges);
        return {ok:false,response:json({error:"Kapasitas tamu pada jaringan ini tercapai. Masuk dengan Google atau coba lagi besok.",code:"guest_network_limit"},429,{"Retry-After":String(secondsUntilNextUtcDay())})};
      }
      charges.push({subject:guestSession.networkSubject,units});
    }
    const globalLimit = dailyLimit(env, "global");
    const globalTotal = await consumeUsage(env, day, "global", units, globalLimit);
    if (globalTotal === null) {
      await refundUsage(env, day, charges);
      return { ok: false, response: limitResponse("global", globalLimit) };
    }
    charges.push({ subject: "global", units });
    // First consumption of the day: prune old counters without losing Core billing evidence.
    if (globalTotal === units) {
      try { await cleanupHistoricalUsage(env, usageDay(new Date(Date.now() - 2 * 86400000))); }
      catch (error) { console.error("Usage cleanup failed:", safeError(error)); }
    }
    return { ok: true, day, charges, identitySubject:subject, ...(guestSession && !user ? { guestNetworkLimit:guestSession.networkLimit } : {}) };
  } catch (error) {
    await refundUsage(env, day, charges);
    if (/no such table/i.test(String(error?.message))) {
      // Fail closed: a missing quota table must never silently disable cost controls.
      console.error("Daily usage limits unavailable; verify and apply D1 migrations before serving chat traffic.");
      return { ok: false, response: json({ error: "Layanan pembatasan pemakaian belum siap. Silakan coba lagi nanti." }, 503) };
    }
    console.error("Daily usage check failed:", safeError(error));
    return { ok: false, response: json({ error: "Layanan pembatasan pemakaian sedang bermasalah. Coba lagi nanti." }, 503) };
  }
}


// Opt-in independent quota for the existing multi-agent workflow only.
// No paid entitlement is inferred; signed-in accounts use the Free cap.
export function multiAgentDailyLimit(env, scope) {
  const raw = env["BOR_MULTI_AGENT_DAILY_LIMIT_" + scope.toUpperCase()];
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 && n <= dailyLimit(env, scope) ? n : 0;
}
export function multiAgentSubject(subject) { return "feature:multi-agent:" + subject; }

export async function reserveMultiAgentUsage(env, user, usage) {
  const scope = user ? "user" : "guest";
  const subject = usage.identitySubject || usage.charges.find(c => c.subject.startsWith(scope + ":"))?.subject;
  const limit = multiAgentDailyLimit(env, scope);
  if (!env.DB || !usage.day || !subject || !limit) return false;
  const feature = multiAgentSubject(subject);
  const provisional = [];
  try {
    if (await consumeUsage(env, usage.day, feature, 1, limit) === null) return false;
    provisional.push({ subject: feature, units: 1 });
    // Preserve the previous global weighted charge of three units. Only
    // the user's own base chat counter becomes independent of this feature.
    const extra = MULTI_AGENT_UNITS - 1;
    const network = !user && usage.charges.find(c => c.subject.startsWith("guest-network:"));
    if (!user && env.BOR_SIGNED_GUEST_ENABLED === "true") {
      if (!network || !Number.isSafeInteger(usage.guestNetworkLimit) || usage.guestNetworkLimit < 1 ||
          await consumeUsage(env, usage.day, network.subject, extra, usage.guestNetworkLimit) === null) {
        await refundUsage(env, usage.day, provisional);
        return false;
      }
      provisional.push({subject:network.subject,units:extra});
    }
    if (await consumeUsage(env, usage.day, "global", extra, dailyLimit(env, "global")) === null) {
      await refundUsage(env, usage.day, provisional);
      return false;
    }
    provisional.push({ subject: "global", units: extra });
    usage.charges.push(...provisional);
    return true;
  } catch {
    await refundUsage(env, usage.day, provisional);
    return false;
  }
}


// Candidate web-chat attempt admission. Default off; never replaces provider
// cost guards. Retain attempts on uncertain failures. Existing daily cleanup
// applies to these pseudonymous keys too.
export async function reserveFairChatAttempt(env, user, usage, requestId) {
  if (env.BOR_FAIR_CHAT_ADMISSION !== "true") return {ok:true};
  const scopes = ["guest","user"];
  const read = name => {
    const raw = env[name];
    if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 && n <= 10000 ? n : null;
  };
  const pools = scopes.map(scope => ({
    ceiling:read("BOR_FAIR_"+scope.toUpperCase()+"_ATTEMPTS"),
    protected:read("BOR_FAIR_"+scope.toUpperCase()+"_FIRST")
  }));
  if (!env.DB?.prepare || !usage.day || !env.USAGE_SALT ||
      pools.some(p=>p.ceiling===null||p.protected===null||p.protected>p.ceiling) ||
      pools[0].ceiling+pools[1].ceiling>dailyLimit(env,"global")) return {ok:false,unavailable:true};
  const scope = user ? "user" : "guest";
  const pool = pools[scopes.indexOf(scope)];
  const subject = usage.identitySubject || usage.charges.find(c=>c.subject.startsWith(scope+":"))?.subject;
  if (!subject) return {ok:false,unavailable:true};
  try {
    const identity = await sha256Hex(JSON.stringify([usage.day,subject,env.USAGE_SALT]));
    const prefix = "fair-attempt:"+scope+":";
    const id = await sha256Hex(requestId || crypto.randomUUID());
    const key = prefix+identity+":"+id;
    const row = await env.DB.prepare(`WITH stats AS (
      SELECT COUNT(*) AS spent, COUNT(DISTINCT substr(subject,?3,64)) AS seen,
      COALESCE(MAX(CASE WHEN substr(subject,?3,64)=?4 THEN 1 ELSE 0 END),0) AS repeated
      FROM daily_usage WHERE day=?1 AND subject>=?2
        AND subject<(substr(?2,1,length(?2)-1)||';')
    )
    INSERT INTO daily_usage(day,subject,units,updated_at)
    SELECT ?1,?5,1,?6 FROM stats
    WHERE spent<?7 AND (repeated=0
      OR spent<?7-MAX(0,?8-seen))
    ON CONFLICT(day,subject) DO NOTHING RETURNING units`)
      .bind(usage.day,prefix,prefix.length+1,identity,key,Math.floor(Date.now()/1000),pool.ceiling,pool.protected).first();
    return {ok:Boolean(row)};
  } catch (error) {
    console.error("Fair admission unavailable:",safeError(error));
    return {ok:false,unavailable:true};
  }
}

// Independent file allowance, explicit configuration only; zero disables the feature.
export function fileQuotaSubject(subject){return "feature:files:"+subject;}
export function fileDailyLimit(env,scope){
  const raw=env["BOR_FILE_DAILY_LIMIT_"+scope.toUpperCase()];
  if(typeof raw!=="string"||!/^\d+$/.test(raw))return 0;
  const n=Number(raw);
  return Number.isSafeInteger(n)&&n>=0&&n<=1000?n:0;
}
