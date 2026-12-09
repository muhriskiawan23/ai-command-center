import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareV3ProductionReleaseConfig,REQUIRED_ACTIVE_VARS} from '../scripts/prepare-v3-production-release.mjs';
import {prepareRc715ActiveReleaseConfig,RC715_ACTIVE_VERSION,RC715_EXTRA_VARS} from '../scripts/rc715-active-release-preflight.mjs';
const source=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const fixture=()=>({deployment:{versions:[{version_id:RC715_ACTIVE_VERSION,percentage:100}]},version:{id:RC715_ACTIVE_VERSION,resources:{bindings:[
 ...[...REQUIRED_ACTIVE_VARS,...RC715_EXTRA_VARS].map(name=>({name,type:'plain_text',text:({URL_READER_ENABLED:'true',TAVILY_EXTRACT_DAILY_URL_LIMIT:'8',BOR_VOICE_ENABLED:'false'})[name]??'fixture'})),
 ...[...prepareV3ProductionReleaseConfig(source).secrets.required,'BOR_GUEST_SESSION_SECRET','EXA_API_KEY'].map(name=>({name,type:'secret_text',text:'synthetic-never-copy'})),
 {name:'AI',type:'ai',project:'<catalog>'},{name:'ASSETS',type:'assets'},
 {name:'DB',type:'d1',database_id:source.d1_databases[0].database_id},
 {name:'CHAT_LIMITER',type:'ratelimit',namespace_id:'947231001',simple:{limit:20,period:60}},
 {name:'BOR_VOICE_STATUS',type:'service',service:'bor-ai-voice-staging',environment:'production'}
]}}});
const binding=(f,n)=>f.version.resources.bindings.find(b=>b.name===n);
test('current 67-binding release preserves active variables and secret names without values',()=>{
 const cfg=prepareRc715ActiveReleaseConfig(source,fixture());
 assert.equal(Object.keys(cfg.vars).length,48);assert.equal(cfg.secrets.required.length,14);
 assert.equal(cfg.vars.URL_READER_ENABLED,'true');assert.equal(cfg.vars.TAVILY_EXTRACT_DAILY_URL_LIMIT,'8');
 assert.equal(cfg.vars.BOR_VOICE_ENABLED,'false');assert.ok(!JSON.stringify(cfg).includes('synthetic-never-copy'));
 assert.equal(cfg.routes,undefined);assert.equal(cfg.triggers,undefined);
});
for(const [name,change] of [
 ['missing binding',f=>f.version.resources.bindings.pop()],
 ['unknown name',f=>binding(f,'EXA_API_KEY').name='UNKNOWN'],
 ['duplicate name',f=>binding(f,'EXA_API_KEY').name='GOOGLE_CLIENT_ID'],
 ['wrong type',f=>binding(f,'EXA_API_KEY').type='plain_text'],
 ['wrong database',f=>binding(f,'DB').database_id='another'],
 ['wrong service',f=>binding(f,'BOR_VOICE_STATUS').service='another'],
 ['wrong service environment',f=>binding(f,'BOR_VOICE_STATUS').environment='staging'],
 ['raised rate limit',f=>binding(f,'CHAT_LIMITER').simple.limit=200],
 ['Reader disabled',f=>binding(f,'URL_READER_ENABLED').text='false'],
 ['Reader cap changed',f=>binding(f,'TAVILY_EXTRACT_DAILY_URL_LIMIT').text='99'],
 ['voice enabled',f=>binding(f,'BOR_VOICE_ENABLED').text='true'],
 ['split deployment',f=>f.deployment.versions.push({version_id:'other',percentage:1})],
 ['version drift',f=>f.version.id='other']
])test('reject '+name,()=>{const f=fixture();change(f);assert.throws(()=>prepareRc715ActiveReleaseConfig(source,f),/preflight rejected/)});
test('reject source rate-limit change',()=>{const s=structuredClone(source);s.ratelimits[0].simple.limit=200;assert.throws(()=>prepareRc715ActiveReleaseConfig(s,fixture()),/preflight rejected/)});
