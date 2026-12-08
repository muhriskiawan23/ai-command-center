// Release candidate boundary. Do not copy validation-only QA routes or assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,relative,join} from 'node:path';
import {audit} from '../scripts/security-secret-audit.mjs';
const root = new URL('../',import.meta.url);
const production = JSON.parse(readFileSync(new URL('wrangler.jsonc',root),'utf8'));
test('release contains no hosted QA assets, route or activation helpers',()=>{
 const forbidden=['src/core/hosted-scheduler-qa.js','scripts/enable-hosted-automation-http.mjs','scripts/enable-hosted-core-read.mjs','scripts/enable-hosted-research-read.mjs','scripts/enable-hosted-studio-write.mjs','scripts/staging-oauth-candidate.mjs'];
 assert.equal(forbidden.some(path=>existsSync(new URL(path,root))),false,'validation-only helper in release');
 const entries=readdirSync(fileURLToPath(new URL('public/',root)),{recursive:true});
 assert.equal(entries.some(path=>/(?:^|[\\/])qa-(?:automation-http|core-read|scheduler-manual|studio-write)(?:[./]|$)/i.test(path)),false,'validation-only public asset in release');
 const entry=readFileSync(new URL('src/index.js',root),'utf8');
 assert.equal(/handleHostedSchedulerQa|hosted-scheduler-qa|\/qa-scheduler/.test(entry),false,'validation-only route in release');
});
test('release recovery and scheduled automation remain default-off and lack pilot identity',()=>{
 for(const name of ['BOR_CORE_RECOVERY_PILOT_ENABLED','BOR_CORE_OPENAI_RECOVERY_READ_ENABLED','BOR_CORE_AUTOMATION_TICK_ENABLED','BOR_CORE_AUTOMATION_RETENTION_ENABLED']){
   assert.ok(production.vars?.[name]===undefined||production.vars[name]==='false','unsafe release flag: '+name);
 }
 for(const name of ['BOR_CORE_RECOVERY_PILOT_OWNER_ID','BOR_CORE_OPENAI_RECOVERY_PROJECT_ID','BOR_CORE_OPENAI_RECOVERY_READ_KEY']){
   assert.equal(Object.hasOwn(production.vars??{},name),false,'pilot binding must not enter release config');
 }
});
test('release tracked-text credential scan emits only redacted category counts',async()=>{
 const result=await audit();
 assert.ok(result.stats.textFiles>0,'empty tracked-text audit');
 assert.ok(result.pass,JSON.stringify({counts:result.counts,stats:result.stats}));
});

const isolatedBillingPaths=new Set(['billing-provider-journal-offline.js','billing-provider-settlement-offline.js','billing-provider-attestation-offline.js','billing-core-integration-offline.js','billing-core-mixed-offline.js','billing-core-gateway-offline.js','billing-typed-settlement-offline.js',join('core','usage-cost-contract.js')]);
const billingReference=/billing-provider-(?:journal|settlement|attestation)-offline|billing-native-fixture-worker|billing-core-integration-offline|billing-core-mixed-offline|billing-core-gateway-offline|billing-typed-settlement-offline|core-metered-scenario-offline|core-provider-protocol-offline|hosted-qa-(?:worker|private-worker|phase-worker|provider-worker|workspace-worker|provider-second-worker)|hosted_qa_(?:runs|private_control|provider_control|provider_second_control)|workspace_hosted_qa_(?:control|runs)|usage-cost-contract/;
function isIsolatedBillingSource(src,path){
 return isolatedBillingPaths.has(relative(resolve(src),resolve(path)));
}
test('offline billing allowlist is root-relative and excludes nested lookalikes',()=>{
 const src=resolve(fileURLToPath(new URL('src/',root)));
 for(const name of isolatedBillingPaths){
   assert.equal(isIsolatedBillingSource(src,join(src,name)),true);
   assert.equal(isIsolatedBillingSource(src,join(src,'nested',name)),false);
   assert.equal(isIsolatedBillingSource(src,join(src,'..',name)),false);
 }
 assert.equal(isIsolatedBillingSource(src,join(src,'index.js')),false);
});
test('synthetic billing journal and native fixture are isolated from ordinary application source',()=>{
 const src=resolve(fileURLToPath(new URL('src/',root)));
 for(const dir of [src,fileURLToPath(new URL('public/',root))]){
   for(const entry of readdirSync(dir,{recursive:true,withFileTypes:true})){
     if(!entry.isFile()||!/[.](?:js|mjs|cjs|ts|tsx|jsx|html|json)$/.test(entry.name))continue;
     const path=join(entry.parentPath,entry.name);
     if(isIsolatedBillingSource(src,path))continue;
     assert.doesNotMatch(readFileSync(path,'utf8'),billingReference,'synthetic financial module reference in '+relative(dir,path));
   }
 }
 assert.equal(production.main,'src/index.js');
 assert.doesNotMatch(JSON.stringify(production),billingReference,'synthetic fixture in production config');
});

test('strict provider dispatch remains opt-in until release authorization',()=>{
 assert.ok(production.vars?.BOR_CORE_STRICT_PROVIDER_DISPATCH===undefined||production.vars.BOR_CORE_STRICT_PROVIDER_DISPATCH==='false');
});

test('hosted QA workflows are isolated to exact validation branches and never trigger from main',()=>{
 const workflows=['bor-core-hosted-qa.yml','bor-core-private-qa-guard.yml','bor-core-private-hosted-phase.yml','bor-core-d1-rest-diagnostic.yml','bor-core-authorized-private-hosted.yml','bor-core-private-provider-proof.yml'];
 for(const name of workflows){
  const content=readFileSync(new URL('.github/workflows/'+name,root),'utf8');
  const triggers=content.slice(content.indexOf('\non:'),content.indexOf('\npermissions:'));
  assert.match(triggers,/branches: \[validation\/core-hosted-qa-20261208\]/,name);
  assert.doesNotMatch(triggers,/workflow_dispatch|schedule:|pull_request|\bmain\b/,name);
 }
});

// The workspace proof has a distinct, exact push branch. Never admit a
// wildcard, extra branch/event, or unfiltered push to the credentialed runner.
test('workspace hosted QA is branch and path isolated from release CI',()=>{
 const expected = new Map([
  ['bor-core-workspace-hosted-guard.yml','paths: [hosted-qa-workspace-worker.mjs, tests/hosted-qa-workspace-worker.test.js, .github/workflows/bor-core-workspace-hosted-guard.yml]'],
  ['bor-core-workspace-hosted-proof.yml','paths: [.github/workflows/bor-core-workspace-hosted-proof.yml]'],
 ]);
 for(const [name,paths] of expected){
  const content=readFileSync(new URL('.github/workflows/'+name,root),'utf8');
  const triggers=content.slice(content.indexOf('\non:'),content.indexOf('\npermissions:')).trim();
  assert.equal(triggers,['on:','  push:','    branches: [validation/core-workspace-hosted-20261208]','    '+paths].join('\n'),name);
 }
 for(const marker of ['hosted-qa-workspace-worker','workspace_hosted_qa_control','workspace_hosted_qa_runs','hosted_qa_provider_second_control']) assert.match(marker,billingReference);
});

test('durable chat admission remains default-off and candidate schema is not a production migration',()=>{
 assert.notEqual(production.vars?.BOR_CORE_DURABLE_CHAT_ADMISSION,'true');
 assert.equal(readdirSync(fileURLToPath(new URL('migrations/',root))).some(name=>/chat.attempt.claim/i.test(name)),false);
});
