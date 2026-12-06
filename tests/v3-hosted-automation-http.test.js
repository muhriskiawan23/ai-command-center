import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';
import {enableHostedCoreRead} from '../scripts/enable-hosted-core-read.mjs';
import {enableHostedResearchRead} from '../scripts/enable-hosted-research-read.mjs';
import {enableHostedStudioWrite} from '../scripts/enable-hosted-studio-write.mjs';
import {enableHostedAutomationHttp} from '../scripts/enable-hosted-automation-http.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const baseline=()=>{const cfg=prepareV3AppStagingConfig(source);cfg.vars.GOOGLE_CLIENT_ID='123456789012-fixture-staging.apps.googleusercontent.com';return enableHostedStudioWrite(enableHostedResearchRead(enableHostedCoreRead(cfg)));};
test('HTTP automation pilot changes exactly one flag, tick and retention stay off',()=>{
 const cfg=baseline(),out=enableHostedAutomationHttp(cfg);
 assert.equal(out.vars.BOR_CORE_AUTOMATIONS_ENABLED,'true');
 assert.equal(cfg.vars.BOR_CORE_AUTOMATIONS_ENABLED,'false');
 assert.deepEqual({...out,vars:{...out.vars,BOR_CORE_AUTOMATIONS_ENABLED:'false'}},cfg);
});
test('HTTP automation pilot rejects tick, retention, recovery, paid flags, wrong database and external bindings',()=>{
 for(const cfg of [{...baseline(),name:'ai-command-center'},{...baseline(),d1_databases:source.d1_databases},{...baseline(),vars:{...baseline().vars,BOR_CORE_AUTOMATION_TICK_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_CORE_AUTOMATION_RETENTION_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_CORE_RECOVERY_PILOT_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_GITHUB_CHAT_TOOLS_ENABLED:'true'}},{...baseline(),vars:{...baseline().vars,BOR_WEB_SEARCH_MODE:'live'}},{...baseline(),vars:{...baseline().vars,BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'1'}},{...baseline(),ai:{binding:'AI'}},{...baseline(),workers_dev:true},{...baseline(),triggers:{crons:[]}}])assert.throws(()=>enableHostedAutomationHttp(cfg),/invalid hosted automation HTTP baseline/);
});
