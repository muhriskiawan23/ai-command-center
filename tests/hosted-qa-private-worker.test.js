import test from 'node:test';
import assert from 'node:assert/strict';
import qa,{PrivatePhase} from '../hosted-qa-private-worker.mjs';
const names=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'],counts=[7,7,4,3,3,2,1,2];
function fixture({mode='synthetic',expires=Date.now()+60000,failAt=-1}={}){
 const calls=[],records=[];let claimed=false,final=null;
 const DB={
  prepare(sql){
   return {
    first:async()=>({mode,expires_at:expires}),
    run:async()=>{
     if(sql.includes('INSERT OR IGNORE')){
      if(claimed)return {meta:{changes:0}};
      claimed=true;return {meta:{changes:1}};
     }
     throw Error('unexpected SQL');
    },
    bind(state,evidence){
     return {run:async()=>{
      final={state,evidence:JSON.parse(evidence)};
      records.push(final);return {meta:{changes:1}};
     }};
    }
   };
  }
 };
 const env={DB,QA_SECRET:'a'.repeat(64),AI:{run(){throw Error('provider must not run')}}};
 const ctx={exports:{PrivatePhase:{async fetch(request){
  const key=new URL(request.url).pathname.slice(4),i=names.indexOf(key);calls.push(key);
  assert.equal(request.method,'POST');assert.equal(request.headers.get('Authorization'),'Bearer '+env.QA_SECRET);
  return Response.json({cases:Array.from({length:counts[i]},()=>key),fixtureProviderBindings:0},{status:i===failAt?500:200});
 }}}};
 return {env,ctx,calls,records,final:()=>final};
}
test('private scheduled runner denies default fetch and all non-fixture entrypoint requests',async()=>{
 const f=fixture();
 assert.equal((await qa.fetch()).status,404);
 for(const path of ['/qa/provider','/qa/status','/qa/unknown']){
  const r=await PrivatePhase.fetch(new Request('https://qa.invalid'+path,{method:'POST',headers:{Authorization:'Bearer '+f.env.QA_SECRET}}),f.env);
  assert.equal(r.status,404);
 }
 assert.equal((await PrivatePhase.fetch(new Request('https://qa.invalid/qa/phase-one',{method:'POST'}),f.env)).status,404);
});
test('private scheduled runner verifies ordered phases once and never invokes provider',async()=>{
 const f=fixture();
 await qa.scheduled({},f.env,f.ctx);
 await qa.scheduled({},f.env,f.ctx);
 assert.deepEqual(f.calls,names);assert.equal(f.records.length,1);
 assert.equal(f.final().state,'passed');assert.equal(f.final().evidence.providerInvoked,false);
 assert.equal(f.final().evidence.phases.flatMap(x=>x.cases).length,29);
});
test('private scheduled runner is inert when off or expired',async()=>{
 for(const options of [{mode:'off'},{expires:Date.now()-1}]){
  const f=fixture(options);await qa.scheduled({},f.env,f.ctx);assert.equal(f.calls.length,0);assert.equal(f.records.length,0);
 }
});
test('private scheduled runner stops after failed phase without retry',async()=>{
 const f=fixture({failAt:1});await qa.scheduled({},f.env,f.ctx);await qa.scheduled({},f.env,f.ctx);
 assert.deepEqual(f.calls,names.slice(0,2));assert.equal(f.final().state,'failed');assert.equal(f.final().evidence.providerInvoked,false);
});
