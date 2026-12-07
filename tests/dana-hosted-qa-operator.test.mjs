import test from 'node:test';
import assert from 'node:assert/strict';
import {runOperator} from '../scripts/run-dana-hosted-qa.mjs';
import {baseline} from '../scripts/dana-hosted-qa-lifecycle.mjs';
import worker from '../src/dana-sandbox-worker.js';
function fixture({logging=true}={}){
 let created=0,executed=0,reads=0;
 const data={'/script-settings':{observability:logging?{enabled:false,logs:{enabled:false,invocation_logs:false},traces:{enabled:false},redact_query_string:true}:null,logpush:false,tail_consumers:null},'/settings':{bindings:[{name:'DANA_SANDBOX_DB',type:'d1',id:baseline.database}]},'/deployments':{deployments:[{versions:[{version_id:baseline.version,percentage:100}]}]},'/secrets':[],'/subdomain':{enabled:true,previews_enabled:false}};
 const env={DANA_QA_CF_ACCOUNT_ID:'a'.repeat(32),DANA_QA_CF_READ_TOKEN:'fixture-read',DANA_QA_CF_WRITE_TOKEN:'fixture-write',DANA_QA_OWNER_APPROVAL:baseline.worker+':temporary-traffic-and-rollback'};
 return {env,fetcher:(url,init)=>worker.fetch(new Request(url,init),{}),readFactory:()=>async p=>{reads++;return data[p]},versionFactory:()=>{created++;return{}},lifecycle:async()=>{executed++;return{authenticatedD1:true,baselineRestored:true,oldTokenRevoked:true}},counts:()=>({created,executed,reads})};
}
const args=['--execute-sandbox-qa'];
test('default mode never creates write adapter',async()=>{const f=fixture();const r=await runOperator(f);assert.equal(r.mode,'read-only');assert.equal(f.counts().created,0);});
test('live mode blocked in CI before reads',async()=>{const f=fixture();await assert.rejects(runOperator({...f,args,env:{...f.env,CI:'true'}}),/forbidden in CI/);assert.equal(f.counts().reads,0);});
test('explicit approval required before reads',async()=>{const f=fixture();await assert.rejects(runOperator({...f,args,env:{...f.env,DANA_QA_OWNER_APPROVAL:''}}),/approval/);assert.equal(f.counts().reads,0);});
test('logging hold prevents write adapter creation',async()=>{const f=fixture({logging:false});await assert.rejects(runOperator({...f,args}),/preflight HOLD/);assert.equal(f.counts().created,0);});
test('read credential cannot be reused for writes',async()=>{const f=fixture();await assert.rejects(runOperator({...f,args,env:{...f.env,DANA_QA_CF_WRITE_TOKEN:f.env.DANA_QA_CF_READ_TOKEN}}),/Separate scoped/);assert.equal(f.counts().created,0);});
test('explicit live path invokes only injected fixture lifecycle',async()=>{const f=fixture();assert.equal((await runOperator({...f,args})).mode,'sandbox-qa');assert.equal(f.counts().created,1);assert.equal(f.counts().executed,1);});
