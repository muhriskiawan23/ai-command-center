import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareActiveBaselineReleaseConfig,prepareV3ProductionReleaseConfig,REQUIRED_ACTIVE_VARS} from '../scripts/prepare-v3-production-release.mjs';
const source = JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const fixture = () => ({deployment:{versions:[{version_id:'fixture',percentage:100}]},version:{id:'fixture',resources:{bindings:[
 ...REQUIRED_ACTIVE_VARS.map(name=>({name,type:'plain_text',text:name==='BOR_VOICE_ENABLED'?'false':'fixture-'+name})),
 ...prepareV3ProductionReleaseConfig(source).secrets.required.map(name=>({name,type:'secret_text',text:'synthetic-secret-never-copy'})),
 ...['AI:ai','ASSETS:assets','DB:d1','CHAT_LIMITER:ratelimit','BOR_VOICE_STATUS:service'].map(s=>{const [name,type]=s.split(':');return {name,type};})
]}}});
test('generator keeps all 32 active variables, preserves pinned source resources, omits secret values',()=>{
 const active=fixture(), config=prepareActiveBaselineReleaseConfig(source,active);
 assert.equal(Object.keys(config.vars).length,32);
 assert.equal(config.vars.BOR_WEB_SEARCH_MODE,'fixture-BOR_WEB_SEARCH_MODE');
 assert.equal(config.vars.BOR_VOICE_ENABLED,'false');
 assert.equal(config.secrets.required.length,12);
 assert.deepEqual(config.d1_databases,source.d1_databases);
 assert.deepEqual(config.services,source.services);
 assert.ok(!JSON.stringify(config).includes('synthetic-secret-never-copy'));
});
test('generator rejects incomplete active snapshot and configuration name drift',()=>{
 const missing=fixture();missing.version.resources.bindings.splice(0,17);
 assert.throws(()=>prepareActiveBaselineReleaseConfig(source,missing),/failed release preflight/);
 const drift=fixture();drift.version.resources.bindings[0].name='UNEXPECTED';
 assert.throws(()=>prepareActiveBaselineReleaseConfig(source,drift),/failed release preflight/);
});
test('generator rejects incorrect production source even with full snapshot',()=>{
 assert.throws(()=>prepareActiveBaselineReleaseConfig({...source,name:'wrong-worker'},fixture()),/unexpected_production_source_configuration/);
});
