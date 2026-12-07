import test from 'node:test';
import assert from 'node:assert/strict';
import {baseline} from '../scripts/dana-hosted-qa-lifecycle.mjs';
import {inspectDANA,makeReadOnlyCloudflare,preflight} from '../scripts/dana-hosted-qa-preflight.mjs';
import worker from '../src/dana-sandbox-worker.js';
function fixture(overrides={}){
 const data={'/script-settings':{observability:{enabled:false,logs:{enabled:false,invocation_logs:false},traces:{enabled:false},redact_query_string:true},logpush:false,tail_consumers:null},'/settings':{bindings:[{name:'DANA_SANDBOX_DB',type:'d1',id:baseline.database}]},'/deployments':{deployments:[{versions:[{version_id:baseline.version,percentage:100}]}]},'/secrets':[],'/subdomain':{enabled:true,previews_enabled:false},...overrides};
 return async p=>data[p];
}
test('exact sandbox and logging readback permit readiness',async()=>{const r=await inspectDANA({read:fixture()});assert.equal(r.authorizedQaReady,true);});
test('null observability blocks authenticated readiness',async()=>{const r=await inspectDANA({read:fixture({'/script-settings':{observability:null,logpush:false,tail_consumers:null}})});assert.equal(r.safeBaseline,true);assert.equal(r.authorizedQaReady,false);});
test('additional bindings and secrets fail closed',async()=>{for(const overrides of [{'/secrets':[{name:'unexpected'}]},{'/settings':{bindings:[]}}])assert.equal((await inspectDANA({read:fixture(overrides)})).safeBaseline,false);});
test('unexpected deployment fails closed',async()=>{assert.equal((await inspectDANA({read:fixture({'/deployments':{deployments:[{versions:[{version_id:'unexpected',percentage:100}]}]}})})).safeBaseline,false);});
test('API adapter permits only fixed read paths',async()=>{let calls=0;const read=makeReadOnlyCloudflare({accountId:'a'.repeat(32),apiToken:'fixture-token',fetcher:async(url,init)=>{calls++;assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(new URL(url).hostname,'api.cloudflare.com');return Response.json({success:true,result:[]});}});await read('/secrets');await assert.rejects(read('/content'),/Unexpected/);assert.equal(calls,1);});
test('public preflight preserves logging hold and verifies HTTP offline',async()=>{const r=await preflight({read:fixture({'/script-settings':{observability:null,logpush:false,tail_consumers:null}}),fetcher:(url,init)=>worker.fetch(new Request(url,init),{})});assert.equal(r.publicHttpVerified,true);assert.equal(r.callbacksDisabled,true);assert.equal(r.authorizedQaReady,false);});
