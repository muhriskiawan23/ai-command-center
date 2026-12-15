import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareV757DarkRelease,verifyV757DarkCandidate} from '../scripts/v757-dark-release-preflight.mjs';
// Captured binding metadata; ordinary plain-text settings replaced by synthetic placeholders.
const baseline={
  "deployment": {
    "versions": [
      {
        "version_id": "32cc771f-3e48-48bf-8eb5-228ee4952631",
        "percentage": 100
      }
    ]
  },
  "version": {
    "id": "32cc771f-3e48-48bf-8eb5-228ee4952631",
    "number": 757,
    "resources": {
      "bindings": [
        {
          "name": "AI",
          "project": "<catalog>",
          "type": "ai"
        },
        {
          "name": "ASSETS",
          "type": "assets"
        },
        {
          "name": "BOR_ACCOUNT_RECOVERY_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_ACCOUNT_RECOVERY_KEY",
          "type": "secret_text"
        },
        {
          "name": "BOR_CORE_CLEANUP_SCHEMA_READY",
          "text": "memory-studio-v1",
          "type": "plain_text"
        },
        {
          "name": "BOR_CORE_RELEASE_CONFIG",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_EXA_SEARCH_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_FEEDBACK_REPORT_OWNER_ID",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_FREE_FEATURE_ISOLATION",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_FREE_QUOTA_PROFILE",
          "text": "free-quota-v1",
          "type": "plain_text"
        },
        {
          "name": "BOR_GITHUB_CHAT_TOOLS_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_GPT_OSS_DAILY_USD_LIMIT",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_GPT_OSS_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_GUEST_SESSION_SECRET",
          "type": "secret_text"
        },
        {
          "name": "BOR_IMAGE_OPENAI_API_KEY",
          "type": "secret_text"
        },
        {
          "name": "BOR_IMAGES_ENABLED",
          "text": "false",
          "type": "plain_text"
        },
        {
          "name": "BOR_LUNA_BROWSER_STREAM_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_LUNA_PROVIDER_STREAM_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_OPENAI_AGENTS_API_KEY",
          "type": "secret_text"
        },
        {
          "name": "BOR_PLUGIN_TOOL_DAILY_USD_LIMIT",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_SEPARATE_ATTACHMENT_QUOTA",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_SEPARATE_MULTI_AGENT_QUOTA",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_SEPARATE_WEB_SEARCH_QUOTA",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_SIGNED_GUEST_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_TEXT_AI_DAILY_USD_LIMIT",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_TEXT_BACKUP_API_KEY",
          "type": "secret_text"
        },
        {
          "name": "BOR_TEXT_BACKUP_DAILY_USD_LIMIT",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_TEXT_BACKUP_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_TEXT_LUNA_PRIMARY",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_TIERED_SEARCH_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_VISION_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_VOICE_ENABLED",
          "text": "false",
          "type": "plain_text"
        },
        {
          "name": "BOR_VOICE_OPENAI_API_KEY",
          "type": "secret_text"
        },
        {
          "environment": "production",
          "name": "BOR_VOICE_STATUS",
          "service": "bor-ai-voice-staging",
          "type": "service"
        },
        {
          "name": "BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_WEB_SEARCH_KILL_SWITCH",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_WEB_SEARCH_MODE",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_WEB_SEARCH_OPENAI_KEY",
          "type": "secret_text"
        },
        {
          "name": "BOR_WEB_SEARCH_OPENAI_MODEL",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "BOR_WEB_SEARCH_PILOT_USER_IDS",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "CHAT_LIMITER",
          "namespace_id": "947231001",
          "simple": {
            "limit": 20,
            "period": 60
          },
          "type": "ratelimit"
        },
        {
          "database_id": "d71231a9-9a04-471c-b904-d1bc843940aa",
          "id": "d71231a9-9a04-471c-b904-d1bc843940aa",
          "name": "DB",
          "type": "d1"
        },
        {
          "name": "EGRESS_PROXY_TOKEN",
          "type": "secret_text"
        },
        {
          "name": "EXA_API_KEY",
          "type": "secret_text"
        },
        {
          "name": "GITHUB_APP_CLIENT_ID",
          "type": "secret_text"
        },
        {
          "name": "GITHUB_APP_CLIENT_SECRET",
          "type": "secret_text"
        },
        {
          "name": "GITHUB_APP_REDIRECT_URI",
          "type": "secret_text"
        },
        {
          "name": "GITHUB_TOKEN_ENCRYPTION_KEY",
          "type": "secret_text"
        },
        {
          "name": "GOOGLE_CLIENT_ID",
          "type": "secret_text"
        },
        {
          "bucket_name": "bor-ai-images",
          "name": "IMAGE_FILES",
          "type": "r2_bucket"
        },
        {
          "name": "IMAGE_QUEUE",
          "queue_name": "bor-ai-image-jobs",
          "type": "queue"
        },
        {
          "name": "SEARCH_DAILY_ATTEMPT_LIMIT_EXA",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "SEARCH_PROVIDER",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "SEARCH_SHARED_BUDGET_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "TAVILY_API_KEY",
          "type": "secret_text"
        },
        {
          "name": "TAVILY_EXTRACT_DAILY_URL_LIMIT",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "TELEGRAM_BOT_TOKEN",
          "type": "secret_text"
        },
        {
          "name": "TELEGRAM_WEBHOOK_SECRET",
          "type": "secret_text"
        },
        {
          "name": "URL_READER_ENABLED",
          "type": "plain_text",
          "text": "fixture-not-live"
        },
        {
          "name": "URL_READER_PROVIDER",
          "type": "plain_text",
          "text": "fixture-not-live"
        }
      ],
      "script_runtime": {
        "assets": {
          "html_handling": "auto-trailing-slash",
          "not_found_handling": "none",
          "static_routing": {
            "user_worker": [
              "/",
              "/index.html"
            ]
          },
          "serve_directly": true,
          "raw_run_worker_first": [
            "/",
            "/index.html"
          ],
          "base_path": "/"
        },
        "compatibility_date": "2026-10-28",
        "compatibility_flags": [
          "enable_request_signal",
          "fetch_redirect_error"
        ],
        "usage_model": "standard"
      }
    }
  }
};
const fresh=()=>structuredClone(baseline);
test('v757 dark release inherits all 62 bindings without returning any values or enabling features',()=>{
 const plan=prepareV757DarkRelease(fresh());
 assert.equal(plan.bindingCount,62);assert.equal(plan.countedVariables,55);assert.equal(plan.remainingVariables,9);assert.equal(plan.authorized,false);
 assert.equal(plan.bindings.length,62);assert.ok(plan.bindings.every(b=>b.type==='inherit'&&Object.keys(b).length===2));
 for(const name of ['BOR_IMAGE_OPENAI_API_KEY','BOR_VOICE_OPENAI_API_KEY','BOR_OPENAI_AGENTS_API_KEY','IMAGE_FILES','IMAGE_QUEUE','BOR_FREE_QUOTA_PROFILE'])assert.ok(plan.bindings.some(b=>b.name===name));
 assert.ok(!plan.bindings.some(b=>b.name==='DANA_COMMERCIAL_DB'));
 assert.ok(!JSON.stringify(plan).includes('fixture-not-live'));
});
test('rejects active version, creative flags, resource and runtime drift',()=>{
 for(const change of [x=>x.deployment.versions[0].percentage=99,x=>x.version.number++,x=>x.version.resources.bindings.pop(),x=>x.version.resources.bindings.find(b=>b.name==='BOR_IMAGES_ENABLED').text='true',x=>x.version.resources.bindings.find(b=>b.name==='BOR_VOICE_ENABLED').text='true',x=>x.version.resources.bindings.find(b=>b.name==='IMAGE_FILES').bucket_name='wrong',x=>x.version.resources.script_runtime.compatibility_flags.pop()]){const x=fresh();change(x);assert.throws(()=>prepareV757DarkRelease(x),/baseline mismatch/);}
});
test('post-upload parity denies resource, ordinary value, missing secret and runtime drift',()=>{
 const a=fresh().version;assert.equal(verifyV757DarkCandidate(a,structuredClone(a)).bindingCount,62);
 for(const change of [x=>x.resources.bindings.find(b=>b.name==='BOR_CORE_RELEASE_CONFIG').text='changed',x=>x.resources.bindings.find(b=>b.name==='IMAGE_QUEUE').queue_name='wrong',x=>x.resources.bindings=x.resources.bindings.filter(b=>b.name!=='BOR_OPENAI_AGENTS_API_KEY'),x=>x.resources.script_runtime.assets.serve_directly=false]){const b=structuredClone(a);change(b);assert.throws(()=>verifyV757DarkCandidate(a,b),/parity failed/);}
});


test('actual baseline generates complete upload config without stale quota variables',async()=>{
 const {readFileSync}=await import('node:fs');
 const {buildV757DarkWranglerConfig}=await import('../scripts/build-v757-dark-wrangler-config.mjs');
 const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 const snapshot=fresh(),config=buildV757DarkWranglerConfig(source,snapshot);
 assert.equal(Object.keys(config.vars).length,38);
 assert.equal(config.secrets.required.length,17);
 assert.equal(config.keep_vars,true);
 assert.equal(config.workers_dev,true);
 assert.equal(config.preview_urls,false);
 assert.deepEqual(config.d1_databases,[{binding:'DB',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'}]);
 assert.equal(config.vars.BOR_FREE_QUOTA_PROFILE,'free-quota-v1');
 assert.equal(config.vars.BOR_IMAGES_ENABLED,'false');
 assert.equal(config.vars.BOR_VOICE_ENABLED,'false');
 for(const name of ['BOR_WEB_SEARCH_USER_DAILY_CALLS','VISION_DAILY_LIMIT_GUEST','VISION_DAILY_LIMIT_USER','VISION_DAILY_LIMIT_GLOBAL','DANA_COMMERCIAL_MODE','BOR_CREATIVE_VOICE_ENABLED','BOR_OPENAI_AGENTS_ENABLED'])assert.ok(!Object.hasOwn(config.vars,name));
 assert.deepEqual(config.r2_buckets,[{binding:'IMAGE_FILES',bucket_name:'bor-ai-images'}]);
 assert.deepEqual(config.queues,{producers:[{binding:'IMAGE_QUEUE',queue:'bor-ai-image-jobs'}]});
 assert.deepEqual(config.compatibility_flags,['enable_request_signal','fetch_redirect_error']);
 for(const k of ['routes','route','triggers','unsafe'])assert.ok(!Object.hasOwn(config,k));
 assert.equal(config.assets.html_handling,'auto-trailing-slash');
 assert.equal(config.assets.not_found_handling,'none');
 assert.throws(()=>buildV757DarkWranglerConfig({...source,name:'other'},snapshot),/source mismatch/);
});

test('inactive upload failure diagnostics disclose only fixed categories and numeric provider codes',async()=>{
 const {classifyDarkUploadFailure}=await import('../scripts/v757-dark-release-preflight.mjs');
 const result=classifyDarkUploadFailure({status:1,stderr:'Authentication error [code: 10000] private-token-DO-NOT-PRINT',stdout:'strict mode: destructive change, value=private-value'});
 assert.deepEqual(result.categories,['strict_config_difference','cloudflare_permission']);
 assert.deepEqual(result.providerCodes,[10000]);
 assert.equal(result.exitCode,1);
 assert.ok(!JSON.stringify(result).includes('private-'));
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:'opaque private text'}).categories,['unclassified']);
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:'Unknown argument: keep-vars'}).categories,['unsupported_cli_argument']);
 assert.equal(classifyDarkUploadFailure({status:null,error:new Error('private path'),signal:'SIGTERM'}).spawnFailure,true);
});


test('Wrangler can bundle the generated inactive config without credentials or upload',{skip:process.env.BOR_V757_OFFLINE_BUNDLE!=='1',timeout:180000},async()=>{
 const {readFileSync,writeFileSync,mkdtempSync,rmSync,unlinkSync}=await import('node:fs');
 const {spawnSync}=await import('node:child_process');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {buildV757DarkWranglerConfig}=await import('../scripts/build-v757-dark-wrangler-config.mjs');
 const {classifyDarkUploadFailure}=await import('../scripts/v757-dark-release-preflight.mjs');
 const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 const config=buildV757DarkWranglerConfig(source,fresh());
 const scratch=mkdtempSync(join(tmpdir(),'bor-v757-bundle-'));
 const path='wrangler.v757-offline-fixture.generated.jsonc';
 let created=false;
 try{
  writeFileSync(path,JSON.stringify(config),{flag:'wx',mode:0o600});created=true;
  // Explicit environment allowlist; never forward production or GitHub credentials.
  const env={PATH:process.env.PATH,HOME:scratch,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:'false'};
  const result=spawnSync('npx',['--yes','wrangler@4.172.1','versions','upload','--config',path,'--strict','--keep-vars','--dry-run','--outdir',join(scratch,'bundle')],{encoding:'utf8',timeout:150000,maxBuffer:8*1024*1024,env});
  assert.equal(result.status,0,JSON.stringify({stage:'offline_bundle',...classifyDarkUploadFailure(result)}));
 }finally{
  if(created)unlinkSync(path);
  rmSync(scratch,{recursive:true,force:true});
 }
});


test('classifies upstream Wrangler remote aborts without exposing remote settings',async()=>{
 const {classifyDarkUploadFailure}=await import('../scripts/v757-dark-release-preflight.mjs');
 const cases=[
  ['The local configuration differs from the remote configuration of your Worker. Aborting the upload operation because of conflicts. private-value','strict_config_difference'],
  ['Unable to fetch bindings, routes, or services metadata from the dashboard. private-value','remote_metadata_read'],
  ['A request to the Cloudflare API (/private-path) failed. [code: 10013] private-value','cloudflare_api_failure'],
  ['TypeError: fetch failed; write EPIPE private-value','network_or_registry'],
 ];
 for(const [stderr,category] of cases){
  const result=classifyDarkUploadFailure({status:1,stderr});
  assert.ok(result.categories.includes(category));
  assert.ok(!JSON.stringify(result).includes('private-'));
 }
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:cases[2][0]}).providerCodes,[10013]);
});


test('strict diff diagnostics report fixed field names but never values',async()=>{
 const {classifyDarkUploadFailure}=await import('../scripts/v757-dark-release-preflight.mjs');
 const result=classifyDarkUploadFailure({status:1,stderr:[
  'The local configuration being used (generated from your local configuration file) differs from the remote configuration of your Worker set via the Cloudflare Dashboard:',
  '  d1_databases: [',
  '+    database_name: "private-db-name"',
  '+    migrations_dir: "private-path"',
  '  ]',
  '-  vars: { PRIVATE: "private-secret" }',
  '+  random_private_field: "private-value"',
  'Uploading the Worker will override the remote configuration with your local one.',
  'strict mode'
 ].join('\n')});
 assert.deepEqual(result.strictReasons,['dashboard_config_diff']);
 assert.deepEqual(result.strictDiffFields,['d1_databases','database_name','migrations_dir','vars']);
 assert.ok(!JSON.stringify(result).includes('private'));
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:'You are about to upload a Worker that was last updated via the script API.'}).strictReasons,['script_api_origin']);
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:'Binding conflicts with an existing remote secret.'}).strictReasons,['secret_name_conflict']);
 assert.deepEqual(classifyDarkUploadFailure({status:1,stderr:'vars: private-value'}).strictDiffFields,[]);
});

test('v758 exact inactive ledger plan preserves all settings and never authorizes dispatch',async()=>{
 const {readFileSync}=await import('node:fs');
 const {prepareV758LedgerBinding}=await import('../scripts/v758-ledger-binding-preflight.mjs');
 const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 const evidence=JSON.parse(readFileSync(new URL('./fixtures/commercial-ledger-d1-snapshot-20261215.json',import.meta.url),'utf8'));
 const snapshot=fresh(),latest=structuredClone(snapshot.version);
 latest.id='bf95756d-dff1-4861-b469-20bae22f045b';latest.number=758;
 latest.annotations={'workers/message':'dark-github-sha:1e4632c0ac688b37a54deb1ed1eabf1381a4d4ca'};
 const args={source,evidence,snapshot,latest};
 const plan=prepareV758LedgerBinding(args);
 assert.equal(plan.expectedBindingCount,63);assert.equal(plan.authorized,false);
 assert.equal(plan.ledgerSchemaSha256,'98d844b34f6d978b1267291c33891636988e0efea2ff4687aacb245cab2a22a4');
 assert.deepEqual(plan.config.d1_databases,[{binding:'DB',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'},{binding:'DANA_COMMERCIAL_DB',database_id:'802872fb-25a6-4275-a9c7-08c1a2a744e2'}]);
 assert.equal(plan.config.vars.BOR_IMAGES_ENABLED,'false');assert.equal(plan.config.vars.BOR_VOICE_ENABLED,'false');
 assert.equal(plan.config.secrets.required.length,17);
 for(const key of ['DANA_COMMERCIAL_MODE','BOR_CREATIVE_VOICE_ENABLED','BOR_OPENAI_AGENTS_ENABLED'])assert.ok(!Object.hasOwn(plan.config.vars,key));
 for(const change of [x=>x.latest.id=x.snapshot.version.id,x=>x.latest.annotations['workers/message']='unexpected',x=>x.latest.resources.bindings.find(b=>b.name==='BOR_VOICE_ENABLED').text='true',x=>x.evidence.counts.dana_review_grant=1,x=>x.evidence.quarantine.previews=true,x=>x.evidence.workerBindings[0].databaseIds.push('802872fb-25a6-4275-a9c7-08c1a2a744e2')]){
  const bad=structuredClone(args);change(bad);assert.throws(()=>prepareV758LedgerBinding(bad));
 }
});
test('v758 ledger candidate accepts only the exact extra binding and unchanged traffic',async()=>{
 const {verifyV758LedgerBinding}=await import('../scripts/v758-ledger-binding-preflight.mjs');
 const snapshot=fresh(),latest=structuredClone(snapshot.version);
 latest.id='bf95756d-dff1-4861-b469-20bae22f045b';latest.number=758;
 latest.annotations={'workers/message':'dark-github-sha:1e4632c0ac688b37a54deb1ed1eabf1381a4d4ca'};
 const candidate=structuredClone(latest);candidate.id='10000000-0000-4000-8000-000000000001';candidate.number=759;
 const id='802872fb-25a6-4275-a9c7-08c1a2a744e2';
 candidate.resources.bindings.push({name:'DANA_COMMERCIAL_DB',type:'d1',id,database_id:id});
 const args={snapshot,latest,candidate,currentDeployment:structuredClone(snapshot.deployment)};
 assert.deepEqual(verifyV758LedgerBinding(args),{bindingCount:63,activeTrafficUnchanged:true,authorized:false});
 for(const change of [x=>x.currentDeployment.versions[0].percentage=99,x=>x.candidate.id=x.latest.id,x=>x.candidate.resources.bindings.at(-1).id='wrong',x=>x.candidate.resources.bindings.push({name:'extra',type:'plain_text',text:'true'}),x=>x.candidate.resources.bindings.find(b=>b.name==='BOR_IMAGES_ENABLED').text='true',x=>x.candidate.resources.bindings.find(b=>b.name==='BOR_OPENAI_AGENTS_API_KEY').type='plain_text',x=>x.candidate.resources.script_runtime.assets.serve_directly=false]){
  const bad=structuredClone(args);change(bad);assert.throws(()=>verifyV758LedgerBinding(bad));
 }
});

test('compact v3 candidate retains all 62 active bindings except the explicit profile delta',async()=>{
 const {prepareCompactV3Candidate,verifyCompactV3Candidate}=await import('../scripts/compact-v3-release-boundary.mjs');
 const {PHASE_ONE_FLAGS,MEMORY_FLAG}=await import('../src/core/compact-release-config.js');
 const snapshot=fresh();
 const binding=v=>v.resources.bindings.find(b=>b.name==='BOR_CORE_RELEASE_CONFIG');
 binding(snapshot.version).text=JSON.stringify({version:1,enabled:[...PHASE_ONE_FLAGS,MEMORY_FLAG]});
 const plan=prepareCompactV3Candidate(snapshot);
 assert.equal(plan.authorized,false);assert.equal(plan.uploadAuthorized,false);assert.equal(plan.cronAuthorized,false);
 const candidate=structuredClone(snapshot.version);candidate.id='11111111-2222-4333-8444-555555555555';candidate.number=760;binding(candidate).text=plan.profile;
 const input={snapshot,candidate,currentDeployment:snapshot.deployment,schedules:[]};
 const result=verifyCompactV3Candidate(input);
 assert.equal(result.bindingCount,62);assert.equal(result.configurationOnly,true);assert.equal(result.commercialLedgerBound,false);
 for(const mutate of [
  x=>x.candidate.resources.bindings.push({name:'DANA_COMMERCIAL_DB',type:'d1',database_id:'802872fb-25a6-4275-a9c7-08c1a2a744e2'}),
  x=>x.candidate.resources.bindings.find(b=>b.name==='BOR_IMAGES_ENABLED').text='true',
  x=>x.candidate.resources.bindings.find(b=>b.name==='BOR_FREE_QUOTA_PROFILE').text='wrong',
  x=>binding(x.candidate).text=JSON.stringify({version:3,enabled:['BOR_CORE_AUTOMATION_TICK_ENABLED']}),
  x=>x.candidate.resources.script_runtime.assets.serve_directly=false,
  x=>x.schedules.push({cron:'7,17,27,37,47,57 * * * *'}),
  x=>x.currentDeployment={versions:[{version_id:x.candidate.id,percentage:100}]},
  x=>x.candidate.id='9c0cef7b-e21d-4723-8a96-b205440088ef'
 ]){const bad=structuredClone(input);mutate(bad);assert.throws(()=>verifyCompactV3Candidate(bad));}
 assert.ok(!JSON.stringify(result).includes('fixture-not-live'));
});

test('dedicated scheduler plan preserves the exact v757 app and starts dark',async()=>{
 const {prepareDedicatedScheduler,SCHEDULER_NAME,SCHEDULER_DIGEST}=await import('../scripts/dedicated-scheduler-release-boundary.mjs');
 const {PHASE_ONE_FLAGS,MEMORY_FLAG}=await import('../src/core/compact-release-config.js');
 const snapshot=fresh();
 snapshot.version.resources.bindings.find(b=>b.name==='BOR_CORE_RELEASE_CONFIG').text=JSON.stringify({version:1,enabled:[...PHASE_ONE_FLAGS,MEMORY_FLAG]});
 const input={snapshot,mainSchedules:[],workerInventory:['ai-command-center','bor-core-phase-one-qa-9d3f38f8']};
 const before=structuredClone(input);
 const plan=prepareDedicatedScheduler(input);
 assert.deepEqual(input,before);
 assert.equal(plan.name,SCHEDULER_NAME);assert.equal(plan.bundleSha256,SCHEDULER_DIGEST);
 assert.deepEqual(plan.bindings,[{name:'DB',type:'d1',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'},{name:'BOR_REVIEW_SCHEDULER_PROFILE',type:'plain_text',text:'disabled'}]);
 assert.equal(plan.workersDev,false);assert.equal(plan.previewsEnabled,false);
 assert.deepEqual(plan.routes,[]);assert.deepEqual(plan.schedules,[]);
 assert.equal(plan.uploadAuthorized,false);assert.equal(plan.cronAuthorized,false);
 for(const change of [x=>x.mainSchedules.push({cron:'* * * * *'}),x=>x.workerInventory.push(SCHEDULER_NAME),x=>x.workerInventory.push('ai-command-center'),x=>x.snapshot.version.resources.bindings.find(b=>b.name==='BOR_CORE_RELEASE_CONFIG').text='{"version":3,"enabled":[]}',x=>x.snapshot.deployment.versions[0].percentage=50]){
  const bad=structuredClone(input);change(bad);assert.throws(()=>prepareDedicatedScheduler(bad));
 }
});
test('dedicated scheduler refuses unknown module bytes and unsafe ingress',async()=>{
 const {verifyDedicatedDarkCandidate,SCHEDULER_NAME,SCHEDULER_DIGEST}=await import('../scripts/dedicated-scheduler-release-boundary.mjs');
 const input={plan:{name:SCHEDULER_NAME,bundleSha256:SCHEDULER_DIGEST,authorized:false,uploadAuthorized:false,cronAuthorized:false},
 version:{main_module:'index.js',compatibility_date:'2026-10-28',compatibility_flags:['nodejs_compat'],urls:[],bindings:[{name:'DB',type:'d1',database_id:'d71231a9-9a04-471c-b904-d1bc843940aa'},{name:'BOR_REVIEW_SCHEDULER_PROFILE',type:'plain_text',text:'disabled'}]},
 modules:[{name:'index.js',content_type:'application/javascript+module',content_base64:Buffer.from('wrong code').toString('base64')}],
 ingress:{workersDev:false,previewsEnabled:false,routes:[],schedules:[]},mainDeployment:fresh().deployment,mainSchedules:[]};
 assert.throws(()=>verifyDedicatedDarkCandidate(input),/dedicated scheduler boundary mismatch/);
});
