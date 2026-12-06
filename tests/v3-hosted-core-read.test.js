import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';
import {enableHostedCoreRead} from '../scripts/enable-hosted-core-read.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const baseline=()=>{const cfg=prepareV3AppStagingConfig(source);cfg.vars.GOOGLE_CLIENT_ID='123456789012-fixture-staging.apps.googleusercontent.com';return cfg;};
test('hosted read candidate modifies exactly three flags without changing any binding or source config',()=>{
 const cfg=baseline(),out=enableHostedCoreRead(cfg);
 const keys=['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED'];
 for(const k of keys){assert.equal(out.vars[k],'true');assert.equal(cfg.vars[k],'false');}
 assert.deepEqual({...out,vars:{...out.vars,...Object.fromEntries(keys.map(k=>[k,'false']))}},cfg);
});
test('hosted read candidate rejects write flags, paid caps, alternate DB, and external bindings',()=>{
 for(const cfg of [{...baseline(),name:'ai-command-center'},{...baseline(),d1_databases:source.d1_databases},{...baseline(),vars:{...baseline().vars,BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1'}},{...baseline(),ai:{binding:'AI'}},{...baseline(),workers_dev:true},{...baseline(),vars:{...baseline().vars,GOOGLE_CLIENT_ID:''}}])assert.throws(()=>enableHostedCoreRead(cfg),/invalid hosted read-only staging baseline/);
});
