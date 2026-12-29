// Alternate staging-only entrypoint; never add this to production Wrangler config.
import pilot from './hosted-worker.js';
import {createPilotTursoDB} from './turso-d1-adapter.mjs';
export default {async fetch(request,env){
  // Require an explicitly separate mode, no native D1 or sensitive production bindings.
  if(env.BOR_PUSH_DATABASE_BACKEND!=='isolated_turso_v1'||env.BOR_PUSH_STAGING_ONLY!=='isolated_pilot_v1'||env.DB||env.AI||env.BOR_LIBRARY_BUCKET||env.BOR_CORE_RELEASE_CONFIG||new URL(request.url).origin!==env.BOR_PUSH_STAGING_ORIGIN) return new Response(null,{status:404});
  try {
    let reason='pilot_guard';
    const DB=createPilotTursoDB({url:env.BOR_PUSH_TURSO_URL,token:env.BOR_PUSH_TURSO_TOKEN,report:code=>{if(reason==='pilot_guard')reason=code;}});
    // Cloudflare bindings may be provided lazily by the environment object.
    // Copy only the exact staging allowlist, not any other bindings.
    const names=['ASSETS','CHAT_LIMITER','BOR_PUSH_STAGING_ONLY','BOR_PUSH_STAGING_ORIGIN','BOR_PUSH_STAGING_ACCESS','BOR_PUSH_STORAGE_KEY','BOR_PUSH_VAPID_PUBLIC_KEY','BOR_PUSH_VAPID_PRIVATE_KEY','BOR_PUSH_ENABLED_SINCE_MS','BOR_USER_REMINDERS_ENABLED','BOR_USER_REMINDER_TICK_ENABLED','BOR_USER_PUSH_ENABLED','BOR_USER_PUSH_OUTBOX_ENABLED','BOR_USER_PUSH_SEND_ENABLED','BOR_PUSH_VAPID_SUBJECT'];
    const isolated={DB,...Object.fromEntries(names.map(name=>[name,env[name]]))};
    // CI may use an expiring, independent test credential only while owner access is unset.
    if(!isolated.BOR_PUSH_STAGING_ACCESS && typeof env.BOR_PUSH_CI_ACCESS==='string'){
      const m=/^(\d{13}):([A-Za-z0-9_-]{43})$/.exec(env.BOR_PUSH_CI_ACCESS);
      if(m && Number(m[1])>Date.now() && Number(m[1])<=Date.now()+900000)isolated.BOR_PUSH_STAGING_ACCESS=m[2];
    }
    const response=await pilot.fetch(request,isolated);
    if(new URL(request.url).pathname==='/pilot-health'&&request.method==='GET'&&!response.ok){
      return Response.json({error:'not_available',stage:reason},{status:503,headers:{'Cache-Control':'no-store'}});
    }
    return response;
  }catch{return Response.json({error:'not_available'},{status:503,headers:{'Cache-Control':'no-store'}});}
}};
