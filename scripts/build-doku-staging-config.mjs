import {writeFileSync} from 'node:fs';
const commercial=process.env.BOR_STAGING_COMMERCIAL_D1_ID;
const auth=process.env.BOR_STAGING_AUTH_D1_ID;
const authName=process.env.BOR_STAGING_AUTH_D1_NAME;
// Opt-in for accounts at the D1 database limit: login tables live in the commercial staging database. Never for production.
const shared=process.env.BOR_STAGING_SHARED_AUTH_D1==='true';
const sharedId='802872fb-25a6-4275-a9c7-08c1a2a744e2';
if(shared&&(authName!=='bor-ai-commercial-billing-staging'||auth!==sharedId||commercial!==sharedId))throw Error('Shared mode allows only the commercial staging database');
if(!shared&&(!/^bor-ai-[a-z0-9-]+-staging$/.test(authName??'')||['bor-ai-billing-staging','bor-ai-commercial-billing-staging'].includes(authName)))throw Error('Dedicated isolated authentication staging database required; shared billing staging is prohibited');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const production='d71231a9-9a04-471c-b904-d1bc843940aa';
if(!uuid.test(commercial??'')||!uuid.test(auth??'')||(!shared&&commercial.toLowerCase()===auth.toLowerCase())||[commercial,auth].some(id=>id.toLowerCase()===production))throw Error('Distinct verified staging D1 identifiers required');
const limiterNamespace=process.env.BOR_STAGING_LIBRARY_LIMITER_NAMESPACE;
if(!/^\d{1,20}$/.test(limiterNamespace??'')||limiterNamespace==='947231001')throw Error('Dedicated staging limiter namespace required');
const checkoutNamespace=process.env.BOR_STAGING_CHECKOUT_LIMITER_NAMESPACE;
if(!/^\d{1,20}$/.test(checkoutNamespace??'')||checkoutNamespace===limiterNamespace||checkoutNamespace==='947231001')throw Error('Dedicated staging checkout limiter namespace required');
const googleClientId=process.env.BOR_STAGING_GOOGLE_CLIENT_ID;
if(!/^[0-9a-z-]+\.apps\.googleusercontent\.com$/.test(googleClientId??''))throw Error('Staging Google OAuth client ID required');
const authLimiterNamespace=process.env.BOR_STAGING_AUTH_LIMITER_NAMESPACE;
if(!/^\d{1,20}$/.test(authLimiterNamespace??'')||[limiterNamespace,checkoutNamespace,'947231001'].includes(authLimiterNamespace))throw Error('Dedicated staging login limiter namespace required');
// Both opt-ins are explicit; the default config stays closed and unreachable.
const sandbox=String(process.env.BOR_STAGING_ENABLE_SANDBOX==='true');
const config={triggers:{crons:['*/10 * * * *']},ratelimits:[{name:'CHAT_LIMITER',namespace_id:authLimiterNamespace,simple:{limit:20,period:60}},{name:'BOR_CHECKOUT_LIMITER',namespace_id:checkoutNamespace,simple:{limit:10,period:60}},{name:'BOR_LIBRARY_LIMITER',namespace_id:limiterNamespace,simple:{limit:10,period:60}}],name:'bor-ai-doku-library-staging',main:'src/index.js',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],workers_dev:process.env.BOR_STAGING_WORKERS_DEV==='true',preview_urls:false,assets:{directory:'./public',binding:'ASSETS',run_worker_first:['/','/index.html']},d1_databases:[{binding:'DB',database_name:authName,database_id:auth},{binding:'BOR_COMMERCIAL_DB',database_name:'bor-ai-commercial-billing-staging',database_id:commercial}],r2_buckets:[{binding:'BOR_LIBRARY_BUCKET',bucket_name:'bor-ai-library-staging'}],vars:{BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:sandbox,BOR_LIBRARY_MUTATIONS:sandbox,BOR_DOKU_CHECKOUT:sandbox,BOR_DOKU_SANDBOX_ACTIVATION:sandbox,GOOGLE_CLIENT_ID:googleClientId,BOR_IMAGES_ENABLED:'false',BOR_REQUIRE_USAGE_BINDINGS:'true'}};
// Only the isolated staging workflow may enable measured provider calls.
const meter=process.env.BOR_DOKU_STAGE_METER_ENABLE==='true';
if(meter){
 if(sandbox!=='true'||process.env.BOR_DOKU_STAGE_METER_SCHEMA!=='true')throw Error('Sandbox and measured schema opt-ins required');
 config.ai={binding:'AI'};
 // Persist staging-only diagnostic console events; omit invocation logs and traces.
 config.observability={enabled:true,logs:{enabled:true,head_sampling_rate:1,invocation_logs:false,persist:true},traces:{enabled:false}};
 config.vars.BOR_DOKU_CREDIT_METERING_ENABLED='true';
 config.vars.BOR_TEXT_AI_DAILY_USD_LIMIT='0.05';
 config.vars.BOR_VISION_ENABLED='false';
 config.vars.BOR_TEXT_BACKUP_ENABLED='false';
 config.vars.BOR_TEXT_LUNA_PRIMARY='false';
}
writeFileSync('wrangler.doku-staging.generated.json',JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
