import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {listStudioTasks,handleCoreTasksRequest} from '../src/core/task-view.js';
const url='https://example.test/api/core/tasks';
const request=(method='GET',suffix='')=>new Request(url+suffix,{method});
const enabled={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true'};
const session=async()=>({id:'u1'});
const opts={getSession:session,now:()=>100};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE image_jobs(id TEXT,user_id TEXT,status TEXT,error_code TEXT,created_at INTEGER,updated_at INTEGER,expires_at INTEGER,prompt TEXT,output_key TEXT)');
 const put=(id,owner,status,error=null,created=10,expiry=200)=>db.prepare('INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,status,error,created,created,expiry,'private prompt','private object key');
 const D1={prepare(sql){assert.match(sql,/^SELECT /);const statement=db.prepare(sql);return {bind(...args){return {all:async()=>({results:statement.all(...args)})};}};}};
 const env={...enabled,DB:D1,CHAT_LIMITER:{limit:async({key})=>{assert.equal(key,'core-tasks:u1');return {success:true};}}};
 return {put,env};
}
test('owner-scoped Studio projection preserves lifecycle and uncertain outcomes; no private content',async t=>{
 const {put,env}=fixture(t);put('queued','u1','queued');put('running','u1','processing');put('finished','u1','completed');put('failed','u1','failed');put('uncertain','u1','failed','image_provider_billing_unverified');put('other','u2','queued');put('expired','u1','expired');put('old','u1','completed',null,10,100);
 const tasks=await listStudioTasks(env.DB,'u1',100);
 assert.deepEqual(Object.fromEntries(tasks.map(x=>[x.id,x.status])),{queued:'pending',running:'running',finished:'succeeded',failed:'failed',uncertain:'reconciliation_required'});
 assert.ok(tasks.every(x=>x.capability==='studio'&&x.kind==='image'&&Object.isFrozen(x)));
 assert.doesNotMatch(JSON.stringify(tasks),/private|error_code|u1|u2/);
});
test('list is bounded and deterministic',async t=>{
 const {put,env}=fixture(t);for(let i=0;i<60;i++)put('j'+String(i).padStart(2,'0'),'u1','queued',null,10+i);
 const tasks=await listStudioTasks(env.DB,'u1',100);assert.equal(tasks.length,50);assert.equal(tasks[0].id,'j59');assert.equal(tasks[49].id,'j10');
});
test('disabled, guest, mutation and query parameter paths do not read storage',async()=>{
 const fail=()=>{throw Error('unexpected storage or session access');};
 const env={...enabled,DB:{prepare:fail},CHAT_LIMITER:{limit:fail}};
 assert.equal((await handleCoreTasksRequest(request(),{...env,BOR_CORE_TASKS_READ_ENABLED:'false'},{getSession:fail})).status,404);
 assert.equal((await handleCoreTasksRequest(request('POST'),env,{getSession:fail})).status,405);
 assert.equal((await handleCoreTasksRequest(request('GET','?userId=u2'),env,{getSession:fail})).status,400);
 assert.equal((await handleCoreTasksRequest(request(),env,{getSession:async()=>null})).status,401);
});
test('disabled source reports coverage without querying unmigrated storage',async()=>{
 const response=await handleCoreTasksRequest(request(),{...enabled,BOR_IMAGE_CHAT_HISTORY_ENABLED:'false',DB:{prepare:()=>{throw Error('unexpected read');}}},opts);
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{version:1,tasks:[],sources:[{capability:'studio',status:'disabled'}]});
});
test('authenticated read is non-cacheable and rate limited before the query',async t=>{
 const {put,env}=fixture(t);put('a','u1','queued');put('b','u2','queued');
 const response=await handleCoreTasksRequest(request(),env,opts);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const data=await response.json();assert.deepEqual(data.tasks.map(x=>x.id),['a']);assert.deepEqual(data.sources,[{capability:'studio',status:'available'}]);
 const limited=await handleCoreTasksRequest(request(),{...env,DB:{prepare:()=>{throw Error('unexpected read');}},CHAT_LIMITER:{limit:async()=>({success:false})}},opts);assert.equal(limited.status,429);
});
test('storage errors and malformed rows fail closed without exposing internals',async t=>{
 const {put,env}=fixture(t);put('bad','u1','unknown');
 for(const e of [env,{...env,DB:{prepare:()=>{throw Error('private SQL detail');}}},{...env,CHAT_LIMITER:null}]){
  const response=await handleCoreTasksRequest(request(),e,opts);assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/private SQL detail|unknown/);
 }
});
