// Alternate staging-only entrypoint; never add this to production Wrangler config.
import pilot from './hosted-worker.js';
import {createPilotTursoDB} from './turso-d1-adapter.mjs';
export default {async fetch(request,env){
  // Require an explicitly separate mode, no native D1 or sensitive production bindings.
  if(env.BOR_PUSH_DATABASE_BACKEND!=='isolated_turso_v1'||env.BOR_PUSH_STAGING_ONLY!=='isolated_pilot_v1'||env.DB||env.AI||env.BOR_LIBRARY_BUCKET||env.BOR_CORE_RELEASE_CONFIG||new URL(request.url).origin!==env.BOR_PUSH_STAGING_ORIGIN) return new Response(null,{status:404});
  try {
    const DB=createPilotTursoDB({url:env.BOR_PUSH_TURSO_URL,token:env.BOR_PUSH_TURSO_TOKEN});
    return await pilot.fetch(request,{...env,DB});
  }catch{return Response.json({error:'not_available'},{status:503,headers:{'Cache-Control':'no-store'}});}
}};
