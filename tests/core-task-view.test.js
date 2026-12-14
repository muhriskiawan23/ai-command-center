import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {listStudioTasks,listJournalTasks,handleCoreTasksRequest} from '../src/core/task-view.js';
const url='https://example.test/api/core/tasks';
const request=(method='GET',suffix='')=>new Request(url+suffix,{method});
const enabled={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true'};
const session=async()=>({id:'u1'});
const opts={getSession:session,now:()=>100};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE image_jobs(id TEXT,user_id TEXT,status TEXT,error_code TEXT,created_at INTEGER,updated_at INTEGER,expires_at INTEGER,prompt TEXT,output_key TEXT)');
 const put=(id,owner,status,error=null,created=10,expiry=200)=>db.prepare('INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?,?,?)').run(id,owner,status,error,created,created,expiry,'private prompt','private object key');
 const D1={prepare(sql){assert.match(sql,/^SELECT /);const statement=db.prepare(sql);return {bind(...args){return {all:async()=>({success:true,results:statement.all(...args)})};}};}};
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

function journalFixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE core_tasks(id TEXT PRIMARY KEY,user_id TEXT,workspace_id TEXT,created_at INTEGER);
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER);
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_json TEXT);
 CREATE TABLE core_chat_research(user_id TEXT,workspace_id TEXT,producer_task_id TEXT,studio_task_id TEXT);`);
 const put=(id,owner,capabilities,created=10,events=[])=>{
  const workspace='w-'+owner;
  db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?)').run(id,owner,workspace,created);
  const plan=capabilities.map((capability,i)=>({id:'s'+i,capability,action:capability+'.example',dependsOn:i?['s'+(i-1)]:[]}));
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run(owner,workspace,id,JSON.stringify(plan),events.length);
  for(const [i,event] of events.entries())db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?)').run(owner,workspace,id,i+1,JSON.stringify({taskId:id,expectedRevision:i,...event}));
 };
 let reads=0;
 const D1={prepare(sql){reads++;assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}};
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',DB:D1,CHAT_LIMITER:{limit:async()=>({success:true})}};
 return {db,put,env,reads:()=>reads};
}
test('opt-in journal projection covers all seven capabilities and excludes chat-owned duplicates and other owners',async t=>{
 const {db,put,env,reads}=journalFixture(t);
 for(const cap of ['chat','research','memory','automations','agent','forge','studio'])put(cap,'u1',[cap]);
 put('workflow','u1',['research','forge'],20,[{type:'start',stepId:'s0',runId:'private-run',admissionRef:'private-admission'}]);
 put('foreign','u2',['agent'],30);put('saved-research','u1',['research'],30);put('saved-studio','u1',['studio'],30);
 db.prepare('INSERT INTO core_chat_research VALUES(?,?,?,?)').run('u1','w-u1','saved-research','saved-studio');
 const response=await handleCoreTasksRequest(request(),env,opts);assert.equal(response.status,200);
 const data=await response.json();assert.equal(data.tasks.length,8);assert.equal(data.tasks[0].id,'workflow');
 assert.deepEqual(data.tasks[0].capabilities,['research','forge']);assert.equal(data.tasks[0].status,'running');
 assert.deepEqual(new Set(data.tasks.slice(1).map(x=>x.capability)),new Set(['chat','research','memory','automations','agent','forge','studio']));
 assert.equal(data.tasks[0].workspaceId,'w-u1');assert.equal(data.tasks[0].revision,1);
 assert.deepEqual(data.journalCoverage,{limit:8,truncated:false});assert.equal(reads(),9);
 assert.doesNotMatch(JSON.stringify(data),/private-run|private-admission|foreign|saved-research|saved-studio/);
});
test('journal list is bounded, gated, and does not turn journal corruption into a success',async t=>{
 const {db,put,env,reads}=journalFixture(t);for(let i=0;i<12;i++)put('j'+i,'u1',['agent'],i);
 const data=await listJournalTasks(env.DB,'u1');assert.equal(data.tasks.length,8);assert.equal(data.tasks[0].id,'j11');assert.equal(data.truncated,true);assert.equal(reads(),9);
 for(const flag of ['BOR_CORE_JOURNAL_LIST_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED']){
  const response=await handleCoreTasksRequest(request(),{...env,[flag]:'false'},opts);assert.equal(response.status,200);assert.deepEqual((await response.json()).tasks,[]);
 }
 assert.equal(reads(),9);
 db.exec("UPDATE core_task_journals SET revision=1 WHERE task_id='j11'");
 const corrupt=await handleCoreTasksRequest(request(),env,opts);assert.equal(corrupt.status,503);
 assert.doesNotMatch(await corrupt.text(),/journal_inconsistent/);
});

test('completed chat Studio inspection becomes visible while untouched placeholder and Research duplicate stay hidden',async t=>{
 const {db,put,env}=journalFixture(t);
 put('research','u1',['research'],20);
 put('pending-studio','u1',['studio'],30);
 put('completed-studio','u1',['studio'],40,[
  {type:'start',stepId:'s0',runId:'private-run',admissionRef:'private-admission'},
  {type:'finish',stepId:'s0',runId:'private-run',receiptRef:'private-receipt',outcome:'succeeded'}
 ]);
 db.exec("INSERT INTO core_chat_research VALUES('u1','w-u1','research','pending-studio'),('u1','w-u1','research','completed-studio')");
 const response=await handleCoreTasksRequest(request(),env,opts);assert.equal(response.status,200);
 const data=await response.json();assert.equal(data.tasks.length,1);
 assert.deepEqual(data.tasks[0],{id:'completed-studio',workspaceId:'w-u1',capability:'studio',capabilities:['studio'],kind:'journal',status:'succeeded',revision:2,createdAt:40,updatedAt:40});
 assert.doesNotMatch(JSON.stringify(data),/private-run|private-admission|private-receipt/);
});
