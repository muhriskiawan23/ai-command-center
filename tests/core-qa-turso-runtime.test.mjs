import test from 'node:test';
import assert from 'node:assert/strict';
import {makeCoreQaWorker} from '../staging/core-qa/turso-runtime.mjs';
import {CORE_QA_TURSO_URL} from '../staging/core-qa/turso-d1-adapter.mjs';
const now=1798520000000, key='x'.repeat(64), env={CORE_QA_MODE:'isolated_turso_core_qa_v1',CORE_QA_TURSO_URL,BOR_CORE_QA_TURSO_TOKEN:'mock',CORE_QA_ACCESS:`${now+600000}:${key}`};
const req=(path,auth=key,method='POST')=>new Request('https://qa.invalid'+path,{method,headers:{Authorization:'Bearer '+auth}});
const fixture=(control={mode:'off',expires_at:0})=>{
 let calls=0, invoked=[];
 const db={prepare:sql=>({first:async()=>control,all:async()=>({results:[{type:'table',n:33}]})})};
 const worker=makeCoreQaWorker({clock:()=>now,dbFactory:()=>{calls++;return db},fixture:async(r,e)=>{invoked.push({path:new URL(r.url).pathname,env:Object.keys(e)});return Response.json(new URL(r.url).pathname==='/qa/status'?{rows:[{phase:'phase-one',state:'passed',evidence_json:'private'}]}:{cases:Array(7).fill('case'),fixtureProviderBindings:0});}});
 return {worker,invoked,calls:()=>calls};
};
test('fail closed on no/expired auth, provider, AI or D1 binding, wrong environment, wrong method',async()=>{
 const f=fixture();for(const [r,e] of [[req('/qa/status','bad'),env],[req('/qa/provider'),env],[req('/qa/status'),{...env,AI:{}}],[req('/qa/status'),{...env,DB:{}}],[req('/qa/status'),{...env,CORE_QA_ACCESS:`${now-1}:${key}`}],[req('/qa/status'),{...env,CORE_QA_TURSO_URL:'libsql://other'}],[req('/qa/status',key,'GET'),env]])assert.equal((await f.worker.fetch(r,e)).status,404);
 assert.equal(f.calls(),0);assert.deepEqual(f.invoked,[]);assert.equal('scheduled' in f.worker,false);
});
test('status is redacted; unarmed phases blocked; armed synthetic phase only',async()=>{
 const f=fixture();const r=await f.worker.fetch(req('/qa/status'),env);assert.equal(r.status,200);const data=await r.json();assert.deepEqual(data.phases,[{phase:'phase-one',state:'passed'}]);assert.equal(data.ai,false);assert.equal(data.cron,false);
 assert.equal((await f.worker.fetch(req('/qa/phase-one'),env)).status,409);
 const armed=fixture({mode:'synthetic',expires_at:now+10000});const run=await armed.worker.fetch(req('/qa/phase-one'),env);assert.equal(run.status,200);assert.deepEqual(armed.invoked,[{path:'/qa/phase-one',env:['DB','QA_SECRET']}]);assert.deepEqual(await run.json(),{phase:'phase-one',passed:true,cases:7,providerBindings:0});
});

test('edge empty request stream accepted; nonempty request rejected',async()=>{const f=fixture();const empty=new Request('https://qa.invalid/qa/status',{method:'POST',headers:{Authorization:'Bearer '+key},body:''});assert.equal((await f.worker.fetch(empty,env)).status,200);const body=new Request('https://qa.invalid/qa/status',{method:'POST',headers:{Authorization:'Bearer '+key},body:'unexpected'});assert.equal((await f.worker.fetch(body,env)).status,404);});
