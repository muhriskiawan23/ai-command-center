import { consumeUsage, usageDay } from "./daily-limits.js";
import { isSearchProviderConfigured, searchExternal } from "./research.js";
import { json } from "./http.js";

const PATH = "/internal/exa-smoke";
const QUERY = "Universitas Trisakti official website";
const headers = {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer"};
const reply = (body,status=200) => json(body,status,headers);

// Explicit owner-only diagnostic. No chat inference, arbitrary query,
// public tier activation, credential disclosure or alternate provider.
export async function handleExaOwnerSmoke(request, env, getSession) {
  const url = new URL(request.url);
  if (url.origin !== "https://app.getborai.com" ||
      env.BOR_EXA_OWNER_SMOKE_ENABLED !== "true" ||
      env.BOR_WEB_SEARCH_MODE !== "v2" ||
      env.BOR_WEB_SEARCH_KILL_SWITCH !== "false" ||
      env.BOR_WEB_SEARCH_PUBLIC_ENABLED === "true" ||
      env.BOR_TIERED_SEARCH_ENABLED === "true" ||
      env.SEARCH_SHARED_BUDGET_ENABLED !== "true" ||
      typeof env.BOR_FEEDBACK_REPORT_OWNER_ID !== "string" ||
      !env.BOR_FEEDBACK_REPORT_OWNER_ID ||
      env.BOR_WEB_SEARCH_PILOT_USER_IDS?.trim() !== env.BOR_FEEDBACK_REPORT_OWNER_ID)
    return reply({error:"not_found"},404);
  let user;
  try { user = await getSession(request,env); }
  catch { return reply({error:"session_unavailable"},503); }
  if (user?.id !== env.BOR_FEEDBACK_REPORT_OWNER_ID) return reply({error:"not_found"},404);
  if (request.method === "GET") {
    return new Response('<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Uji Exa BOR AI</title><main><h1>Uji koneksi Exa</h1><p>Uji khusus pemilik: pencarian publik tetap nonaktif. Satu pencarian tetap, maksimal dua percobaan API dalam satu hari UTC. Tidak menggunakan AI teks.</p><form method="post" action="'+PATH+'"><button type="submit">Jalankan satu pengujian Exa</button></form></main></html>',{headers:{...headers,"Referrer-Policy":"same-origin","Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
  }
  if (request.method !== "POST") return reply({error:"method_not_allowed"},405);
  if (request.headers.get("Origin") !== url.origin) return reply({error:"origin_invalid"},403);
  // The diagnostic can never enlarge the provider ceiling beyond two attempts.
  const selected = {...env, SEARCH_PROVIDER:"exa", BOR_EXA_SEARCH_ENABLED:"true", SEARCH_DAILY_ATTEMPT_LIMIT_EXA:"2"};
  if (!isSearchProviderConfigured(selected)) return reply({error:"provider_not_configured"},503);
  if (request.signal?.aborted) return reply({error:"cancelled"},400);
  try {
    if (await consumeUsage(env,usageDay(),"feature:web-search:exa-owner-smoke",1,1) === null)
      return reply({error:"diagnostic_daily_limit"},429);
  } catch { return reply({error:"diagnostic_budget_unavailable"},503); }
  try {
    const result = await searchExternal(QUERY,"web",selected,{signal:request.signal});
    const usable = (result.results??[]).filter(x=>x.ok===true);
    const officialSource = usable.some(x=>{try {return new URL(x.url).hostname==="trisakti.ac.id";} catch {return false;}});
    const ok = usable.length>0 && officialSource && !result.reason;
    return reply({ok,provider:"exa",usableSources:usable.length,officialSource,attempts:result.diagnostics?.attempts??null,reason:result.reason??null},ok?200:502);
  } catch { return reply({ok:false,error:"diagnostic_failed"},502); }
}
