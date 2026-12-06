// Release candidate boundary. Do not copy validation-only QA routes or assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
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
