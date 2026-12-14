import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';

const production = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url),'utf8'));
const stage = ()=>prepareV3AppStagingConfig(production);

test('full app V3 staging is isolated, uses distinct D1/rate limit, and has no production routes',()=>{
  const s=stage();
  assert.equal(s.name,'bor-ai-v3-app-staging');
  assert.equal(s.main,'src/index.js');
  assert.equal(s.d1_databases.length,1);
  assert.equal(s.d1_databases[0].database_id,'b3df3d18-d572-428d-bce5-c1442a71f90f');
  assert.equal(s.d1_databases[0].database_name,'bor-ai-v3-isolated-staging-20261130');
  assert.notEqual(s.d1_databases[0].database_id,production.d1_databases[0].database_id);
  assert.notEqual(s.ratelimits[0].namespace_id,production.ratelimits[0].namespace_id);
  assert.equal(s.assets.directory,'./public');
  assert.equal(s.workers_dev,false);
  assert.equal(s.preview_urls,false);
  for(const key of ['routes','route','triggers','services','ai','queues','r2_buckets','kv_namespaces','durable_objects','workflows','hyperdrive'])assert.equal(s[key],undefined);
  assert.equal(production.ai.binding,'AI');
});

test('all optional paid/provider/OAuth capabilities default OFF; secrets are never copied',()=>{
  const s=stage();
  for(const [key,value] of Object.entries({
    BOR_CORE_AUTOMATIONS_ENABLED:'false', BOR_CORE_AUTOMATION_TICK_ENABLED:'false',
    BOR_CORE_AUTOMATION_RETENTION_ENABLED:'false',
    BOR_CORE_TASKS_READ_ENABLED:'false',
    BOR_CORE_JOURNAL_READ_ENABLED:'false',
    BOR_CORE_JOURNAL_LIST_ENABLED:'false',
    BOR_CORE_RESEARCH_HANDOFF_ENABLED:'false',
    BOR_CORE_STUDIO_REPORT_ENABLED:'false',
    BOR_CORE_STUDIO_INSPECT_ENABLED:'false',
    BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'false',
    BOR_CORE_CONNECTORS_READ_ENABLED:'false',
    BOR_VOICE_ENABLED:'false', BOR_WEB_SEARCH_MODE:'off', BOR_WEB_SEARCH_KILL_SWITCH:'true',
    SEARCH_PROVIDER:'disabled', BOR_WEB_SEARCH_DAILY_CALLS:'0',
    BOR_WEB_SEARCH_USER_DAILY_CALLS:'0',BOR_WEB_SEARCH_DAILY_MICRO_USD:'0',
    BOR_WEB_SEARCH_MONTHLY_MICRO_USD:'0', BOR_PLUGIN_TOOL_DAILY_USD_LIMIT:'0',
    BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED:'false',
    URL_READER_ENABLED:'false', BOR_GITHUB_CHAT_TOOLS_ENABLED:'false',
    BOR_GPT_OSS_ENABLED:'false', BOR_TEXT_BACKUP_ENABLED:'false',
    BOR_TEXT_LUNA_PRIMARY:'false', BOR_VISION_ENABLED:'false',
    BOR_TEXT_AI_DAILY_USD_LIMIT:'0', BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0',
    BOR_WORKERS_TEXT_SETTLEMENT_ENABLED:'false', BOR_LUNA_TEXT_SETTLEMENT_ENABLED:'false',
    BOR_GROQ_EVALUATION_ENABLED:'false',
    BOR_IMAGES_ENABLED:'false', BOR_ACCOUNT_RECOVERY_ENABLED:'false'
  }))assert.equal(s.vars[key],value);
  assert.equal(s.vars.TAVILY_API_KEY,undefined);
  assert.equal(s.vars.GOOGLE_CLIENT_ID,undefined);
  assert.equal(s.vars.BOR_WEB_SEARCH_OPENAI_KEY,undefined);
});

test('generator rejects production D1, arbitrary DB and unexpected source bindings',()=>{
  assert.throws(()=>prepareV3AppStagingConfig(production,production.d1_databases[0].database_id),/unapproved_staging_database/);
  assert.throws(()=>prepareV3AppStagingConfig(production,'00000000-0000-0000-0000-000000000000'),/unapproved_staging_database/);
  assert.throws(()=>prepareV3AppStagingConfig(production,'9a95595b-4e69-422f-89f5-58fed3a4e07f'),/unapproved_staging_database/);
  assert.throws(()=>prepareV3AppStagingConfig({...production,name:'other-worker'}),/unexpected_source_config/);
  assert.throws(()=>prepareV3AppStagingConfig({...production,d1_databases:[{binding:'DB',database_id:'not-production'}]}),/unexpected_source_config/);
});


test('no-spend generator never copies real AI or other external resource bindings',()=>{
  const s=prepareV3AppStagingConfig({...production,
    services:[{binding:'PROD_SERVICE',service:'production'}],
    queues:{producers:[{binding:'Q',queue:'production'}]},
    r2_buckets:[{binding:'BUCKET',bucket_name:'production'}],
    kv_namespaces:[{binding:'KV',id:'synthetic'}],
    durable_objects:{bindings:[{name:'DO',class_name:'Production'}]},
    workflows:[{binding:'FLOW',name:'production',class_name:'Production'}],
    hyperdrive:[{binding:'PG',id:'synthetic'}]
  });
  for(const key of ['ai','services','queues','r2_buckets','kv_namespaces','durable_objects','workflows','hyperdrive'])assert.equal(s[key],undefined);
});

// Even a future production configuration with a recovery pilot enabled must
// never propagate that authorization or its owner/project/key to staging.
test('recovery pilot is explicitly off and no provider identity or credential is copied',()=>{
  const s=prepareV3AppStagingConfig({...production,vars:{...production.vars,
    BOR_CORE_RECOVERY_PILOT_ENABLED:'true', BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',
    BOR_CORE_RECOVERY_PILOT_OWNER_ID:'synthetic-owner', BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:'synthetic-project',
    BOR_CORE_OPENAI_RECOVERY_READ_KEY:'synthetic-key'
  }});
  assert.equal(s.vars.BOR_CORE_RECOVERY_PILOT_ENABLED,'false');
  assert.equal(s.vars.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED,'false');
  for(const key of ['BOR_CORE_RECOVERY_PILOT_OWNER_ID','BOR_CORE_OPENAI_RECOVERY_PROJECT_ID','BOR_CORE_OPENAI_RECOVERY_READ_KEY'])assert.equal(s.vars[key],undefined);
});


test('staging generator rejects unreviewed asset routing and options',()=>{
  for(const route of [false,true,[],['/'],['/','/index.html','/api/*'],undefined]){
    assert.throws(()=>prepareV3AppStagingConfig({...production,assets:{...production.assets,run_worker_first:route}}),/unexpected_source_config/);
  }
  assert.throws(()=>prepareV3AppStagingConfig({...production,assets:{...production.assets,not_found_handling:'single-page-application'}}),/unexpected_source_config/);
});
test('staging generator rejects unreviewed compatibility flags and returns independent arrays',()=>{
  for(const flags of [[],['synthetic_unknown_flag'],['enable_request_signal','synthetic_unknown_flag'],undefined]){
    assert.throws(()=>prepareV3AppStagingConfig({...production,compatibility_flags:flags}),/unexpected_source_config/);
  }
  const s=stage();
  assert.deepEqual(s.assets,production.assets);
  assert.deepEqual(s.compatibility_flags,production.compatibility_flags);
  s.assets.run_worker_first.push('/api/*');
  s.compatibility_flags.push('synthetic');
  assert.deepEqual(stage().assets.run_worker_first,['/','/index.html']);
  assert.deepEqual(stage().compatibility_flags,['enable_request_signal']);
});


test('staging rejects unreviewed compatibility dates and pins the reviewed runtime',()=>{
  assert.equal(stage().compatibility_date,'2026-10-28');
  for(const date of [undefined,null,'2026-10-27','2026-10-29','invalid',20261028]){
    assert.throws(()=>prepareV3AppStagingConfig({...production,compatibility_date:date}),/unexpected_source_config/);
  }
});
test('staging refuses production limiter namespace collision or ambiguous inventory',()=>{
  const limiter=production.ratelimits[0];
  for(const ratelimits of [undefined,[],[null],[{...limiter,namespace_id:'947231030'}],[{...limiter,namespace_id:947231030}],[{...limiter,namespace_id:'0947231030'}],[{...limiter,namespace_id:''}],[{...limiter,name:'OTHER'}],[limiter,{...limiter,namespace_id:'947231030'}]]){
    assert.throws(()=>prepareV3AppStagingConfig({...production,ratelimits}),/unexpected_source_config/);
  }
  assert.equal(stage().ratelimits[0].namespace_id,'947231030');
});
