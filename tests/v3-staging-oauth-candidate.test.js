import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3AppStagingConfig} from '../scripts/prepare-v3-app-staging.mjs';
import {attachDedicatedStagingOAuth} from '../scripts/staging-oauth-candidate.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const baseline=()=>prepareV3AppStagingConfig(source);
const reply=(body,status=200)=>async()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const production='123456789012-fixture-production.apps.googleusercontent.com';
test('explicit OAuth upload adds only public staging client after isolated public read',async()=>{
 const cfg=baseline(),out=await attachDedicatedStagingOAuth(cfg,async(url,options)=>{
 assert.equal(url,'https://app.getborai.com/api/config');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');assert.equal(options.headers,undefined);
 return reply({googleSignInEnabled:true,googleClientId:production})();
 });
 assert.match(out.vars.GOOGLE_CLIENT_ID,/\.apps\.googleusercontent\.com$/);
 assert.notEqual(out.vars.GOOGLE_CLIENT_ID,production);
 delete out.vars.GOOGLE_CLIENT_ID;assert.deepEqual(out,cfg);assert.equal(cfg.vars.GOOGLE_CLIENT_ID,undefined);
});
test('same production client, absent public config, and disabled or malformed OAuth fail closed',async()=>{
 const candidate=await attachDedicatedStagingOAuth(baseline(),reply({googleSignInEnabled:true,googleClientId:production}));
 for(const body of [{googleSignInEnabled:true,googleClientId:candidate.vars.GOOGLE_CLIENT_ID},{},{googleSignInEnabled:false,googleClientId:production},{googleSignInEnabled:true,googleClientId:'malformed'}])await assert.rejects(attachDedicatedStagingOAuth(baseline(),reply(body)));
 await assert.rejects(attachDedicatedStagingOAuth(baseline(),reply({},403)));
 await assert.rejects(attachDedicatedStagingOAuth(baseline(),async()=>{throw Error('network unavailable')}));
});
test('wrong worker, production database, alternate ingress and preexisting OAuth fail before any network read',async()=>{
 const never=()=>{assert.fail('must not read public config')};
 for(const cfg of [{...baseline(),name:'ai-command-center'},{...baseline(),d1_databases:source.d1_databases},{...baseline(),workers_dev:true},{...baseline(),preview_urls:true},{...baseline(),vars:{GOOGLE_CLIENT_ID:production}}])await assert.rejects(attachDedicatedStagingOAuth(cfg,never),/invalid OAuth staging baseline/);
});
