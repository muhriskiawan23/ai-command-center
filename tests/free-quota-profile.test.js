import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCompactReleaseEnv, resolveFreeQuotaEnv, FREE_QUOTA_BINDING, FREE_QUOTA_VERSION, FREE_QUOTA_VALUES, INITIAL_COMPACT_RELEASE_CONFIG, COMPACT_RELEASE_BINDING, DEFERRED_FLAGS } from '../src/core/compact-release-config.js';

const expected = Object.freeze({
  BOR_FILE_DAILY_LIMIT_USER:'20', BOR_GUEST_NETWORK_DAILY_SESSIONS:'10',
  BOR_GUEST_NETWORK_DAILY_UNITS:'150', BOR_MULTI_AGENT_DAILY_LIMIT_USER:'10',
  BOR_SEARCH_TURN_DAILY_LIMIT_GUEST:'1', BOR_SEARCH_TURN_DAILY_LIMIT_USER:'10',
  BOR_WEB_SEARCH_DAILY_CALLS:'3', BOR_WEB_SEARCH_DAILY_MICRO_USD:'780000',
  BOR_WEB_SEARCH_MONTHLY_MICRO_USD:'1300000', BOR_WEB_SEARCH_USER_DAILY_CALLS:'3',
  VISION_DAILY_LIMIT_GLOBAL:'40', VISION_DAILY_LIMIT_GUEST:'2', VISION_DAILY_LIMIT_USER:'8'
});

test('exact thirteen approved quota values restored from one profile; net twelve slots',()=>{
  assert.deepEqual(FREE_QUOTA_VALUES,expected);
  const env={DB:{},IMAGE_QUEUE:{},BOR_IMAGES_ENABLED:'false',FAKE_SECRET:'synthetic-only'};
  const direct={...env,...expected};
  const packed={...env,[FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION};
  assert.equal(Object.keys(direct).length-Object.keys(packed).length,12);
  const resolved=resolveCompactReleaseEnv(packed);
  for(const [key,value] of Object.entries(direct)) assert.equal(resolved[key],value,key);
  assert.deepEqual(Object.keys(packed).sort(),[...Object.keys(env),FREE_QUOTA_BINDING].sort());
});

test('legacy quota configuration remains unchanged when profile absent',()=>{
  const env={...expected,BOR_VOICE_ENABLED:'false'};
  assert.equal(resolveFreeQuotaEnv(env),env);
  assert.equal(resolveCompactReleaseEnv(env),env);
});

test('malformed and mixed profiles reject instead of falling back to higher limits',()=>{
  for(const value of [undefined,null,'','free-quota-v2',{},'{"DB":"bad"}','__proto__']){
    assert.throws(()=>resolveCompactReleaseEnv({[FREE_QUOTA_BINDING]:value}),/free_quota_profile_invalid/);
  }
  for(const key of Object.keys(expected)){
    assert.throws(()=>resolveCompactReleaseEnv({[FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION,[key]:expected[key]}),/free_quota_profile_invalid/);
  }
});

test('profile works alongside release flags without changing payment gates or binding identities',()=>{
  const db={},queue={},service={};
  const env={DB:db,IMAGE_QUEUE:queue,BOR_VOICE_STATUS:service,[FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION,[COMPACT_RELEASE_BINDING]:INITIAL_COMPACT_RELEASE_CONFIG};
  const resolved=resolveCompactReleaseEnv(env);
  assert.equal(resolved.DB,db); assert.equal(resolved.IMAGE_QUEUE,queue); assert.equal(resolved.BOR_VOICE_STATUS,service);
  for(const [key,value] of Object.entries(expected))assert.equal(resolved[key],value);
  for(const key of DEFERRED_FLAGS)assert.equal(resolved[key],'false');
  assert.equal(resolved.DANA_COMMERCIAL_MODE,'disabled');
});


test('v753 profile preserves workspace memory and cleanup for every feature subset',async()=>{
 const {PHASE_ONE_FLAGS,MEMORY_FLAG,SAFETY_FLAGS,CLEANUP_SCHEMA_BINDING,CLEANUP_SCHEMA_VERSION}=await import('../src/core/compact-release-config.js');
 const flags=[...PHASE_ONE_FLAGS,MEMORY_FLAG];
 assert.equal(flags.length,10);
 for(let mask=0;mask<1024;mask++){
   const enabled=flags.filter((_,i)=>mask&(1<<i));
   const common={DB:{},BOR_IMAGES_ENABLED:'false',BOR_VOICE_ENABLED:'false',
     [COMPACT_RELEASE_BINDING]:JSON.stringify({version:1,enabled}),
     [CLEANUP_SCHEMA_BINDING]:CLEANUP_SCHEMA_VERSION};
   const baseline=resolveCompactReleaseEnv({...common,...expected});
   const packed=resolveCompactReleaseEnv({...common,[FREE_QUOTA_BINDING]:FREE_QUOTA_VERSION});
   const {[FREE_QUOTA_BINDING]:profile,...rest}=packed;
   assert.deepEqual(rest,baseline);
   for(const key of SAFETY_FLAGS)assert.equal(rest[key],'true');
   assert.equal(rest[MEMORY_FLAG],enabled.includes(MEMORY_FLAG)?'true':'false');
 }
});
