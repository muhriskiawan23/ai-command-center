import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';
import {enableHostedCoreRead} from '../scripts/enable-hosted-core-read.mjs';
import {enableHostedResearchRead} from '../scripts/enable-hosted-research-read.mjs';
import {enableHostedStudioWrite} from '../scripts/enable-hosted-studio-write.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const baseline=()=>{const cfg=prepareV3AppStagingConfig(source);cfg.vars.GOOGLE_CLIENT_ID='123456789012-fixture-staging.apps.googleusercontent.com';return enableHostedResearchRead(enableHostedCoreRead(cfg));};
test('third pilot only enables deterministic Studio inspection and report storage',()=>{
 const cfg=baseline(),out=enableHostedStudioWrite(cfg);
 const keys=['BOR_CORE_STUDIO_INSPECT_ENABLED','BOR_CORE_STUDIO_REPORT_STORE_ENABLED'];
 for(const k of keys){assert.equal(cfg.vars[k],'false');assert.equal(out.vars[k],'true');}
 assert.deepEqual({...out,vars:{...out.vars,...Object.fromEntries(keys.map(k=>[k,'false']))}},cfg);
});
test('third pilot fails closed on paid flags, recovery, automations, external bindings, or other DB',()=>{
 for(const cfg of [{...baseline(),name:'ai-command-center'},{...baseline(),d1_databases:source.d1_databases},{...baseline(),vars:{...baseline().vars,BOR_CORE_AUTOMATIONS_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_CORE_RECOVERY_PILOT_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_GITHUB_CHAT_TOOLS_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_WEB_SEARCH_MODE:'live'}},{...baseline(),vars:{...baseline().vars,BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1'}},{...baseline(),ai:{binding:'AI'}},{...baseline(),workers_dev:true},{...baseline(),queues:{producers:[]}}])assert.throws(()=>enableHostedStudioWrite(cfg),/invalid hosted studio write baseline/);
});
