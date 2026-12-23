import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveCompactReleaseEnv as resolve, COMPACT_RELEASE_BINDING as C, CLEANUP_SCHEMA_BINDING as S, CLEANUP_SCHEMA_VERSION as V, PHASE_ONE_FLAGS, MEMORY_FLAG, SAFETY_FLAGS, DEFERRED_FLAGS, SINGLE_ATTEMPT_FLAG } from '../src/core/compact-release-config.js';
const enabled = [...PHASE_ONE_FLAGS, MEMORY_FLAG];
const packed = flags => JSON.stringify({version:1,enabled:flags});
const check = (env, flags=[], ready=false) => {
  for(const k of enabled) assert.equal(env[k], flags.includes(k)?'true':'false',k);
  for(const k of SAFETY_FLAGS) assert.equal(env[k],ready?'true':'false',k);
  for(const k of DEFERRED_FLAGS) assert.equal(env[k],'false',k);
  assert.equal(env.DANA_COMMERCIAL_MODE,'disabled');
};
test('legacy direct staging unchanged',()=>{const env={BOR_FORGE_STAGING_ENABLED:'true'};assert.equal(resolve(env),env)});
test('unmigrated production never admits phase one or memory',()=>{for(const v of [undefined,'','true','wrong'])check(resolve({[C]:packed(enabled),[S]:v}));check(resolve({[C]:packed(enabled)}))});
test('all 1024 subsets preserve bindings and safety controls',()=>{const DB={},ASSETS={},AI={};for(let m=0;m<1024;m++){const flags=enabled.filter((_,i)=>m&(1<<i));const env={DB,ASSETS,AI,URL_READER_ENABLED:'true',[C]:packed(flags),[S]:V};const r=resolve(env);check(r,flags,true);for(const k of Object.keys(env))assert.equal(r[k],env[k])}});
test('malformed or absent packed config preserves cleanup after migration',()=>{for(const raw of [undefined,null,{},'', '{','null','[]','{"version":2,"enabled":[]}',packed(['DB']),packed(['BOR_FORGE_STAGING_ENABLED']),packed(['DANA_COMMERCIAL_NOTIFY_ENABLED']),packed([MEMORY_FLAG,MEMORY_FLAG]),' '.repeat(4097)])check(resolve({[C]:raw,[S]:V}),[],true);check(resolve({[S]:V}),[],true)});
test('direct flag conflict disables features, not safety',()=>{for(const k of [...enabled,...SAFETY_FLAGS,...DEFERRED_FLAGS,'DANA_COMMERCIAL_MODE'])check(resolve({[C]:packed(enabled),[S]:V,[k]:'true'}),[],true)});
test('all-off rollback retains cleanup and fence',()=>{check(resolve({[C]:packed([]),[S]:V}),[],true);check(resolve({[C]:packed([])}))});

test('all Worker entrypoints normalize compact configuration before dispatch', () => {
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /async queue\(batch, env\) \{ await consumeImageQueue\(batch, resolveCompactReleaseEnv\(env\)\)/);
  assert.match(source, /async scheduled\(event, env, ctx\) \{\s*env = resolveCompactReleaseEnv\(env\)/);
  assert.match(source, /async fetch\(request, env\) \{\s*env = resolveCompactReleaseEnv\(env\)/);
});

// The opt-in review profile must never enable a paid or external execution path.
test('compact v2 review tick is opt-in and requires the automation HTTP feature',()=>{
 const tick='BOR_CORE_AUTOMATION_TICK_ENABLED', auto='BOR_CORE_AUTOMATIONS_ENABLED';
 const v2=flags=>JSON.stringify({version:2,enabled:flags});
 const env={DB:{},[S]:V};
 for(const raw of [packed([auto,tick]),v2([tick]),v2([auto,tick,tick]),v2([auto,tick,'BOR_CORE_AUTOMATION_RETENTION_ENABLED']),v2([auto,tick,'DANA_COMMERCIAL_METERING_ENABLED']),v2([auto,tick,'BOR_FORGE_STAGING_ENABLED']),v2([auto,tick,'BOR_CORE_DURABLE_CHAT_ADMISSION'])])check(resolve({...env,[C]:raw}),[],true);
 for(const flags of [[],[auto],enabled])check(resolve({...env,[C]:v2(flags)}),flags,true);
 const active=resolve({...env,[C]:v2([...enabled,tick])});
 for(const k of enabled)assert.equal(active[k],'true',k);
 for(const k of DEFERRED_FLAGS)assert.equal(active[k],k===tick?'true':'false',k);
 assert.equal(active.DANA_COMMERCIAL_MODE,'disabled');
 assert.equal(active.DB,env.DB);
 for(const k of SAFETY_FLAGS)assert.equal(active[k],'true');
 check(resolve({...env,[C]:v2([auto,tick]),[tick]:'true'}),[],true);
 check(resolve({...env,[C]:v2([auto,tick]),[S]:'wrong'}));
 check(resolve({...env,[C]:packed(enabled)}),enabled,true);
});

test('compact v3 derives single-attempt budget only from explicit valid review profile',()=>{
 const auto='BOR_CORE_AUTOMATIONS_ENABLED',tick='BOR_CORE_AUTOMATION_TICK_ENABLED';
 const v=(version,flags)=>JSON.stringify({version,enabled:flags});
 const env={DB:{},[S]:V};
 for(const version of [1,2,3]){
  for(const flags of [[],[auto]]){
   const r=resolve({...env,[C]:v(version,flags)});
   check(r,flags,true);assert.equal(r[SINGLE_ATTEMPT_FLAG],'false');
  }
 }
 const r=resolve({...env,[C]:v(3,[...enabled,tick])});
 assert.equal(r[SINGLE_ATTEMPT_FLAG],'true');assert.equal(r[tick],'true');
 for(const k of enabled)assert.equal(r[k],'true');
 for(const k of SAFETY_FLAGS)assert.equal(r[k],'true');
 for(const k of DEFERRED_FLAGS)assert.equal(r[k],k===tick?'true':'false');
 assert.equal(r.DANA_COMMERCIAL_MODE,'disabled');assert.equal(r.DB,env.DB);
 assert.equal(resolve({...env,[C]:v(2,[auto,tick])})[SINGLE_ATTEMPT_FLAG],'false');
 for(const raw of [v(3,[tick]),v(3,[auto,tick,SINGLE_ATTEMPT_FLAG]),v(3,[auto,tick,tick]),v(3,[auto,tick,'BOR_CORE_AUTOMATION_RETENTION_ENABLED']),v(3,[auto,tick,'DANA_COMMERCIAL_NOTIFY_ENABLED']),v(4,[auto,tick])]){
  const x=resolve({...env,[C]:raw});check(x,[],true);assert.equal(x[SINGLE_ATTEMPT_FLAG],'false');
 }
 for(const direct of ['true','false']){
  const x=resolve({...env,[C]:v(3,[auto,tick]),[SINGLE_ATTEMPT_FLAG]:direct});check(x,[],true);assert.equal(x[SINGLE_ATTEMPT_FLAG],'false');
 }
 const wrong=resolve({...env,[S]:'wrong',[C]:v(3,[auto,tick])});check(wrong);assert.equal(wrong[SINGLE_ATTEMPT_FLAG],'false');
});

test('compact owner Dispatcher pilot requires explicit v4 + schema latch, never global durable admission',()=>{
 const owner='owner-1', pilot='BOR_CORE_DISPATCH_CHAT_ENABLED', latch='BOR_CORE_DISPATCH_CHAT_SCHEMA_READY';
 const v=flags=>JSON.stringify({version:4,enabled:flags});
 const env={[C]:v([...enabled,pilot]),[S]:V,BOR_FEEDBACK_REPORT_OWNER_ID:owner};
 const disabled=resolve(env);
 assert.equal(disabled[pilot],'false');assert.equal(disabled.BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
 const ready=resolve({...env,[latch]:'dispatcher-chat-v1'});
 assert.equal(ready[pilot],'true');assert.equal(ready.BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
 assert.equal(ready.BOR_CORE_DISPATCH_CHAT_OWNER_DURABLE,'true');
 assert.equal(ready.DANA_COMMERCIAL_MODE,'disabled');
 for(const k of enabled)assert.equal(ready[k],'true');
 for(const invalid of ['true','wrong',''])assert.equal(resolve({...env,[latch]:invalid})[pilot],'false');
 assert.equal(resolve({...env,[latch]:'dispatcher-chat-v1',BOR_FEEDBACK_REPORT_OWNER_ID:''})[pilot],'false');
 assert.equal(resolve({...env,[latch]:'dispatcher-chat-v1',[pilot]:'true'})[pilot],'false');
 assert.equal(resolve({...env,[latch]:'dispatcher-chat-v1',[C]:v([pilot,'BOR_CORE_DURABLE_CHAT_ADMISSION'])})[pilot],'false');
});
test('owner-scoped admission survives pilot rollback and excludes guest/non-owner',async()=>{
 const {scopeDispatcherChatAdmission:scope}=await import('../src/core/compact-release-config.js');
 const env={ [C]:packed(enabled),[S]:V,BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',BOR_FEEDBACK_REPORT_OWNER_ID:'owner-1'};
 const rollback=resolve(env);
 assert.equal(rollback.BOR_CORE_DISPATCH_CHAT_ENABLED,'false');
 assert.equal(scope(rollback,{id:'owner-1'}).BOR_CORE_DURABLE_CHAT_ADMISSION,'true');
 assert.equal(scope(rollback,{id:'other'}).BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
 assert.equal(scope(rollback,null).BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
 assert.equal(rollback.BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
 assert.equal(scope(resolve({...env,BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'wrong'}),{id:'owner-1'}).BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
});

test('bounded Agent planning requires explicit owner schema-latched v4 flag',()=>{
 const flag='BOR_CORE_DISPATCH_AGENT_ENABLED',base={[S]:V,BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'dispatcher-chat-v1',BOR_FEEDBACK_REPORT_OWNER_ID:'owner-1'};
 const packed=version=>JSON.stringify({version,enabled:[flag]});
 assert.equal(resolve({...base,[C]:packed(4)})[flag],'true');
 assert.equal(resolve({...base,[C]:packed(3)})[flag],'false');
 assert.equal(resolve({...base,[C]:packed(4),BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:'wrong'})[flag],'false');
 assert.equal(resolve({...base,[C]:packed(4),[flag]:'true'})[flag],'false');
 assert.equal(resolve({...base,[C]:packed(4)}).BOR_FORGE_STAGING_ENABLED,'false');
 assert.equal(resolve({...base,[C]:packed(4)}).BOR_CORE_DURABLE_CHAT_ADMISSION,'false');
});
