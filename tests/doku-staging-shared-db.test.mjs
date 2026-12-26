import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../scripts/build-doku-staging-config.mjs',import.meta.url));
const id='802872fb-25a6-4275-a9c7-08c1a2a744e2',other='11111111-1111-1111-1111-111111111111';
const production='d71231a9-9a04-471c-b904-d1bc843940aa',name='bor-ai-commercial-billing-staging';
function build(extra){
 const cwd=mkdtempSync(join(tmpdir(),'doku-shared-'));
 const env={PATH:process.env.PATH,BOR_STAGING_COMMERCIAL_D1_ID:id,BOR_STAGING_AUTH_D1_ID:id,BOR_STAGING_AUTH_D1_NAME:name,BOR_STAGING_LIBRARY_LIMITER_NAMESPACE:'849001',BOR_STAGING_CHECKOUT_LIMITER_NAMESPACE:'849002',BOR_STAGING_AUTH_LIMITER_NAMESPACE:'849003',BOR_STAGING_GOOGLE_CLIENT_ID:'1-a.apps.googleusercontent.com',...extra};
 const run=spawnSync(process.execPath,[script],{cwd,env});
 const config=run.status===0?JSON.parse(readFileSync(join(cwd,'wrangler.doku-staging.generated.json'),'utf8')):null;
 rmSync(cwd,{recursive:true,force:true});
 return config;
}
test('shared auth database needs explicit opt-in',()=>{
 assert.equal(build({}),null);
 assert.equal(build({BOR_STAGING_SHARED_AUTH_D1:'1'}),null);
 const config=build({BOR_STAGING_SHARED_AUTH_D1:'true'});
 assert.deepEqual(config.d1_databases.map(d=>[d.binding,d.database_id]),[['DB',id],['BOR_COMMERCIAL_DB',id]]);
});
test('shared mode rejects any other database, including production',()=>{
 for(const change of [{BOR_STAGING_AUTH_D1_ID:production,BOR_STAGING_COMMERCIAL_D1_ID:production},{BOR_STAGING_AUTH_D1_ID:other,BOR_STAGING_COMMERCIAL_D1_ID:other},{BOR_STAGING_AUTH_D1_ID:other},{BOR_STAGING_AUTH_D1_NAME:'bor-ai-chat'}])
  assert.equal(build({BOR_STAGING_SHARED_AUTH_D1:'true',...change}),null);
});

test('origin probe config is disabled by default and requires time-bounded staging opt-in',()=>{
 const normal=build({BOR_STAGING_SHARED_AUTH_D1:'true',BOR_STAGING_ENABLE_SANDBOX:'true'});assert.equal(normal.vars.BOR_DOKU_PROBE_DIGEST,undefined);
 const opts={BOR_STAGING_SHARED_AUTH_D1:'true',BOR_STAGING_ENABLE_SANDBOX:'true',BOR_STAGING_DOKU_PROBE_DIGEST:'a'.repeat(64),BOR_STAGING_DOKU_PROBE_EXPIRES_MS:String(Date.now()+120000)};
 const enabled=build(opts);assert.equal(enabled.vars.BOR_DOKU_PROBE_DIGEST,'a'.repeat(64));
 assert.equal(build({...opts,BOR_STAGING_ENABLE_SANDBOX:'false'}),null);assert.equal(build({...opts,BOR_STAGING_DOKU_PROBE_EXPIRES_MS:'1'}),null);
});
