import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3ProductionReleaseConfig, PRODUCTION_UPLOAD_ARGS} from '../scripts/prepare-v3-production-release.mjs';
const source = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));

test('release targets exactly production D1 while preserving AI/assets/rate limit/service bindings',()=>{
  const c = prepareV3ProductionReleaseConfig(source);
  assert.equal(c.name,'ai-command-center');
  assert.equal(c.main,'src/index.js');
  assert.equal(c.d1_databases[0].database_id,'d71231a9-9a04-471c-b904-d1bc843940aa');
  assert.equal(c.ai.binding,'AI');
  assert.equal(c.assets.binding,'ASSETS');
  assert.equal(c.ratelimits[0].name,'CHAT_LIMITER');
  assert.equal(c.services[0].binding,'BOR_VOICE_STATUS');
  assert.equal(c.routes,undefined);
  assert.equal(c.triggers,undefined);
});
test('stale source vars never override live search-v2 budgets, eligibility, Tavily and URL Reader; Voice off',()=>{
  const c=prepareV3ProductionReleaseConfig(source);
  assert.deepEqual(c.vars,{BOR_VOICE_ENABLED:'false'});
  assert.equal(c.vars.SEARCH_PROVIDER,undefined);
  assert.equal(c.vars.BOR_WEB_SEARCH_MODE,undefined);
  assert.equal(c.vars.URL_READER_ENABLED,undefined);
  assert.equal(c.vars.BOR_WEB_SEARCH_PILOT_USER_IDS,undefined);
  assert.equal(c.vars.GOOGLE_CLIENT_ID,undefined);
  assert.equal(PRODUCTION_UPLOAD_ARGS.includes('--keep-vars'),true);
  assert.equal(PRODUCTION_UPLOAD_ARGS.includes('--strict'),true);
  assert.equal(PRODUCTION_UPLOAD_ARGS.includes('deploy'),false);
});
test('all currently required production secrets are names only; never stored in the generated config',()=>{
  const c=prepareV3ProductionReleaseConfig(source);
  assert.ok(c.secrets.required.includes('BOR_WEB_SEARCH_OPENAI_KEY'));
  assert.ok(c.secrets.required.includes('GOOGLE_CLIENT_ID'));
  assert.ok(c.secrets.required.includes('TAVILY_API_KEY'));
  assert.ok(c.secrets.required.includes('GITHUB_TOKEN_ENCRYPTION_KEY'));
  assert.ok(c.secrets.required.includes('BOR_ACCOUNT_RECOVERY_KEY'));
  assert.ok(c.secrets.required.every(s=>typeof s==='string'));
  assert.equal(JSON.stringify(c).includes('110934864268196969992'),false);
});
test('fails closed on drift, arbitrary D1, rate limit, asset or service changes',()=>{
  assert.throws(()=>prepareV3ProductionReleaseConfig({...source,name:'another-worker'}),/unexpected_production_source_configuration/);
  assert.throws(()=>prepareV3ProductionReleaseConfig({...source,d1_databases:[{binding:'DB',database_id:'b3df3d18-d572-428d-bce5-c1442a71f90f'}]}),/unexpected_production_source_configuration/);
  assert.throws(()=>prepareV3ProductionReleaseConfig({...source,ratelimits:[]}),/unexpected_production_source_configuration/);
  assert.throws(()=>prepareV3ProductionReleaseConfig({...source,services:[]}),/unexpected_production_source_configuration/);
});
