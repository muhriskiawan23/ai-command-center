import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';
import {enableHostedCoreRead} from '../scripts/enable-hosted-core-read.mjs';
import {enableHostedResearchRead} from '../scripts/enable-hosted-research-read.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const baseline=()=>{const cfg=prepareV3AppStagingConfig(source);cfg.vars.GOOGLE_CLIENT_ID='123456789012-fixture-staging.apps.googleusercontent.com';return enableHostedCoreRead(cfg);};
test('second hosted read pilot changes only Connector status, Research handoff and Studio export flags',()=>{
 const cfg=baseline(),out=enableHostedResearchRead(cfg);
 const keys=['BOR_CORE_CONNECTORS_READ_ENABLED','BOR_CORE_RESEARCH_HANDOFF_ENABLED','BOR_CORE_STUDIO_REPORT_ENABLED'];
 for(const k of keys){assert.equal(out.vars[k],'true');assert.equal(cfg.vars[k],'false');}
 assert.deepEqual({...out,vars:{...out.vars,...Object.fromEntries(keys.map(k=>[k,'false']))}},cfg);
});
test('second hosted read pilot rejects enabled inspection/storage, paid or external execution configuration',()=>{
 for(const cfg of [{...baseline(),name:'ai-command-center'},{...baseline(),d1_databases:source.d1_databases},{...baseline(),vars:{...baseline().vars,BOR_CORE_STUDIO_REPORT_STORE_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_CORE_STUDIO_INSPECT_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_GITHUB_CHAT_TOOLS_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_WEB_SEARCH_MODE:'live'}},{...baseline(),vars:{...baseline().vars,BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1'}},{...baseline(),ai:{binding:'AI'}},{...baseline(),workers_dev:true}])assert.throws(()=>enableHostedResearchRead(cfg),/invalid hosted research read baseline/);
});
