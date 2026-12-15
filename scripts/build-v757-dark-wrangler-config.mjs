// Generates a local, private Wrangler configuration. No network or upload.
import { prepareV757DarkRelease } from './v757-dark-release-preflight.mjs';
export function buildV757DarkWranglerConfig(source, snapshot) {
 const plan=prepareV757DarkRelease(snapshot);
 const fail=()=>{throw Error('dark Wrangler source mismatch');};
 if(source?.name!=='ai-command-center'||source.main!=='src/index.js'||source.ai?.binding!=='AI'||source.ai.remote!==true||
 source.assets?.directory!=='./public'||source.assets.binding!=='ASSETS'||
 source.d1_databases?.length!==1||source.d1_databases[0].binding!=='DB'||source.d1_databases[0].database_id!=='d71231a9-9a04-471c-b904-d1bc843940aa'||
 source.services?.length!==1||source.services[0].binding!=='BOR_VOICE_STATUS'||source.services[0].service!=='bor-ai-voice-staging'||
 source.ratelimits?.length!==1||source.ratelimits[0].name!=='CHAT_LIMITER'||source.ratelimits[0].namespace_id!=='947231001'||source.ratelimits[0].simple?.limit!==20||source.ratelimits[0].simple?.period!==60)fail();
 const vars=Object.fromEntries(snapshot.version.resources.bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text]));
 const required=snapshot.version.resources.bindings.filter(b=>b.type==='secret_text').map(b=>b.name).sort();
 // Never merge source.vars: it contains legacy quotas that conflict with the compact profile.
 return {$schema:source.$schema,name:source.name,main:source.main,
 // Preserve the verified live subdomain configuration. With no routes, Wrangler
 // defaults preview_urls to true; the live Worker has previews disabled.
 workers_dev:true,preview_urls:false,
 compatibility_date:plan.compatibility_date,compatibility_flags:plan.compatibility_flags,
 ai:{binding:'AI',remote:true},previews:{ai:{binding:'AI'}},
 assets:{directory:'./public',binding:'ASSETS',run_worker_first:plan.assetsConfig.run_worker_first,html_handling:plan.assetsConfig.html_handling,not_found_handling:plan.assetsConfig.not_found_handling},
 // Match Wrangler's remote metadata mapper exactly. Optional name and migration
 // directory are local-only and turn the D1 array entry into a strict diff.
 // The verified database ID is sufficient; this workflow never runs migrations.
 d1_databases:[{binding:'DB',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'}],
 services:[{binding:'BOR_VOICE_STATUS',service:'bor-ai-voice-staging',environment:'production'}],
 ratelimits:[{name:'CHAT_LIMITER',namespace_id:'947231001',simple:{limit:20,period:60}}],
 r2_buckets:[{binding:'IMAGE_FILES',bucket_name:'bor-ai-images'}],
 queues:{producers:[{binding:'IMAGE_QUEUE',queue:'bor-ai-image-jobs'}]},
 vars,secrets:{required},keep_vars:true};
}
