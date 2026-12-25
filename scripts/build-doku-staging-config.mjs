import {writeFileSync} from 'node:fs';
const commercial=process.env.BOR_STAGING_COMMERCIAL_D1_ID;
const auth=process.env.BOR_STAGING_AUTH_D1_ID;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const production='d71231a9-9a04-471c-b904-d1bc843940aa';
if(!uuid.test(commercial??'')||!uuid.test(auth??'')||commercial.toLowerCase()===auth.toLowerCase()||[commercial,auth].some(id=>id.toLowerCase()===production))throw Error('Distinct verified staging D1 identifiers required');
const config={name:'bor-ai-doku-library-staging',main:'src/index.js',compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],workers_dev:false,preview_urls:false,assets:{directory:'./public',binding:'ASSETS',run_worker_first:['/','/index.html']},d1_databases:[{binding:'DB',database_name:'bor-ai-billing-staging',database_id:auth},{binding:'BOR_COMMERCIAL_DB',database_name:'bor-ai-commercial-billing-staging',database_id:commercial}],r2_buckets:[{binding:'BOR_LIBRARY_BUCKET',bucket_name:'bor-ai-library-staging'}],vars:{BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:'false',BOR_IMAGES_ENABLED:'false',BOR_REQUIRE_USAGE_BINDINGS:'true'}};
writeFileSync('wrangler.doku-staging.generated.json',JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
