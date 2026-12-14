import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {handleCoreTasksRequest,listSavedResearchTasks} from '../src/core/task-view.js';
const request=new Request('https://example.test/api/core/tasks');
const opts={getSession:async()=>({id:'u1'}),now:()=>100};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE messages(id INTEGER PRIMARY KEY,user_id TEXT,conversation_id TEXT,role TEXT,created_at INTEGER,content TEXT);
 CREATE TABLE core_chat_research(response_id INTEGER,user_id TEXT,conversation_id TEXT,workspace_id TEXT,producer_task_id TEXT,artifact_id TEXT,digest TEXT);
 CREATE TABLE core_artifact_versions(user_id TEXT,workspace_id TEXT,artifact_id TEXT,version INTEGER,digest TEXT,producer_task_id TEXT);
 CREATE TABLE core_research_evidence(user_id TEXT,workspace_id TEXT,artifact_id TEXT,version INTEGER,evidence_json TEXT);
 CREATE TABLE image_jobs(id TEXT,user_id TEXT,status TEXT,error_code TEXT,created_at INTEGER,updated_at INTEGER,expires_at INTEGER);`);
 const put=(n,owner='u1',created=n)=>{
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(n,owner,'c'+owner,'assistant',created,'private content');
  db.prepare('INSERT INTO core_chat_research VALUES(?,?,?,?,?,?,?)').run(n,owner,'c'+owner,'w'+owner,'r'+n,'a'+n,'digest'+n);
  db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?)').run(owner,'w'+owner,'a'+n,1,'digest'+n,'r'+n);
  db.prepare('INSERT INTO core_research_evidence VALUES(?,?,?,?,?)').run(owner,'w'+owner,'a'+n,1,'private evidence');
 };
 let reads=0;const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'false',CHAT_LIMITER:{limit:async()=>({success:true})},DB:{prepare(sql){reads++;assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}}};
 return {db,put,env,reads:()=>reads};
}
test('saved evidence projection isolates owner and excludes missing or mismatched artifacts',async t=>{
 const f=fixture(t);for(let n=1;n<=5;n++)f.put(n,n===2?'u2':'u1');
 f.db.exec("DELETE FROM core_research_evidence WHERE artifact_id='a3'; UPDATE core_artifact_versions SET digest='wrong' WHERE artifact_id='a4'; UPDATE messages SET role='user' WHERE id=5;");
 const tasks=await listSavedResearchTasks(f.env.DB,'u1');assert.deepEqual(tasks,[{id:'r1',capability:'research',kind:'saved_evidence',status:'succeeded',createdAt:1,updatedAt:1}]);assert.doesNotMatch(JSON.stringify(tasks),/private|digest|u1/);
});
test('research-only reads avoid disabled Studio source and use existing authentication/limit',async t=>{
 const f=fixture(t);f.put(1);f.db.exec('DROP TABLE image_jobs');
 const r=await handleCoreTasksRequest(request,f.env,opts);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');const data=await r.json();assert.deepEqual(data.sources,[{capability:'studio',status:'disabled'},{capability:'research',status:'available'}]);assert.equal(data.tasks[0].id,'r1');
 const before=f.reads();assert.equal((await handleCoreTasksRequest(request,f.env,{...opts,getSession:async()=>null})).status,401);assert.equal((await handleCoreTasksRequest(request,{...f.env,CHAT_LIMITER:{limit:async()=>({success:false})}},opts)).status,429);assert.equal(f.reads(),before);
});
test('combined list is ordered and capped globally, with independent source flags',async t=>{
 const f=fixture(t);for(let n=1;n<=60;n++)f.put(n);f.db.exec("INSERT INTO image_jobs VALUES('image1','u1','queued',NULL,100,100,200)");
 const r=await handleCoreTasksRequest(request,{...f.env,BOR_IMAGE_CHAT_HISTORY_ENABLED:'true'},opts);const data=await r.json();assert.equal(data.tasks.length,50);assert.equal(data.tasks[0].id,'image1');assert.equal(data.tasks[1].id,'r60');assert.equal(data.tasks.at(-1).id,'r12');
 f.db.exec('DROP TABLE core_chat_research');const studio=await handleCoreTasksRequest(request,{...f.env,BOR_CORE_RESEARCH_HANDOFF_ENABLED:'false',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true'},opts);assert.equal(studio.status,200);assert.deepEqual((await studio.json()).tasks.map(x=>x.id),['image1']);
});
test('enabled missing schema fails closed without SQL details',async t=>{
 const f=fixture(t);f.db.exec('DROP TABLE core_chat_research');const r=await handleCoreTasksRequest(request,f.env,opts);assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/core_chat_research|no such table/);
});

test('journal detail reference is opt-in and belongs only to the signed-in owner',async t=>{
 const f=fixture(t);f.put(1);f.put(2,'u2');
 const off=await (await handleCoreTasksRequest(request,f.env,opts)).json();assert.equal(Object.hasOwn(off.tasks[0],'workspaceId'),false);
 const on=await (await handleCoreTasksRequest(request,{...f.env,BOR_CORE_JOURNAL_READ_ENABLED:'true'},opts)).json();assert.deepEqual(on.tasks.map(({id,workspaceId})=>({id,workspaceId})),[{id:'r1',workspaceId:'wu1'}]);
});
