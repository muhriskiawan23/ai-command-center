import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/dana-sandbox-worker.js';
import { baseline,runQaLifecycle } from '../scripts/dana-hosted-qa-lifecycle.mjs';

function fixture({installFails=false,restoreFails=false,badBaseline=false,scopeFails=false,proofFails=false,dispatchFenceFails=false,revocationFails=false}={}){
  let digest,originalDigest,installs=0,restores=0,reads=0;
  const state={worker:baseline.worker,version:baseline.version,traffic:100,database:baseline.database,bindingCount:1,secrets:[],previewEnabled:false,logpush:false,tailConsumers:0,loggingVerified:!badBaseline};
  const adapter={
    inspect:async()=>({...state,secrets:[...state.secrets]}),
    installDigest:async({name,digest:value})=>{
      installs++;assert.equal(name,baseline.secret);assert.match(value,/^[0-9a-f]{64}$/);
      digest=value;originalDigest=value;state.secrets=[name];state.bindingCount=2;state.version='temporary-fixture-version';
      if(installFails)throw Error('Ambiguous install');
    },
    confirmScopedDigest:async()=>!scopeFails && state.secrets.length===1 && state.bindingCount===2,
    restoreBaseline:async()=>{
      restores++;
      if(restoreFails)throw Error('Cleanup error');
      digest=undefined;state.secrets=[];state.bindingCount=1;state.version=baseline.version;
    }
  };
  const fetcher=async(url,init)=>{
    const req=new Request(url,init);
    assert.equal(new URL(url).origin,'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev');
    const env={DANA_SANDBOX_QA_TOKEN_SHA256:digest||((revocationFails&&restores)?originalDigest:undefined),DANA_SANDBOX_DB:{prepare(){reads++;return{bind(){return{first:async()=>({invoice_ok:proofFails?0:1,attempt_ok:1,evidence_ok:1,dispatch_fence_ok:dispatchFenceFails?0:1})}}}}}};
    return worker.fetch(req,env);
  };
  return {adapter,fetcher,counts:()=>({installs,restores,reads}),state};
}
const run=f=>runQaLifecycle({...f,authorized:true});
test('successful proof restores baseline and rejects old bearer',async()=>{
  const f=fixture();assert.deepEqual(await run(f),{authenticatedD1:true,queryRejected:true,callbacksDisabled:true,baselineRestored:true,oldTokenRevoked:true,paymentEnabled:false});assert.deepEqual(f.counts(),{installs:1,restores:1,reads:1});assert.deepEqual(f.state.secrets,[]);
});
test('no authorization means no mutation',async()=>{
  const f=fixture();await assert.rejects(runQaLifecycle(f),/Owner authorization/);assert.equal(f.counts().installs,0);
});
test('unverified logging blocks mutation',async()=>{
  const f=fixture({badBaseline:true});await assert.rejects(run(f),/Baseline or logging/);assert.equal(f.counts().installs,0);
});
test('ambiguous installation always triggers cleanup',async()=>{
  const f=fixture({installFails:true});await assert.rejects(run(f),/Ambiguous install/);assert.equal(f.counts().restores,1);assert.deepEqual(f.state.secrets,[]);
});
test('unexpected scope fails closed and restores',async()=>{
  const f=fixture({scopeFails:true});await assert.rejects(run(f),/Temporary scope/);assert.equal(f.counts().reads,0);assert.equal(f.counts().restores,1);
});
test('failed D1 proof still restores',async()=>{
  const f=fixture({proofFails:true});await assert.rejects(run(f),/Authenticated QA status/);assert.equal(f.counts().restores,1);
});
test('failed restoration is a hard failure',async()=>{
  const f=fixture({restoreFails:true});await assert.rejects(run(f),/CLEANUP UNVERIFIED/);
});
test('accepting the old token after restore is a hard failure',async()=>{
  const f=fixture({revocationFails:true});await assert.rejects(run(f),/CLEANUP UNVERIFIED/);
});
test('missing dispatch fence fails closed and still restores baseline',async()=>{
  const f=fixture({dispatchFenceFails:true});await assert.rejects(run(f),/Authenticated QA status/);assert.equal(f.counts().restores,1);assert.deepEqual(f.state.secrets,[]);
});
