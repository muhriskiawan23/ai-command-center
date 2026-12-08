import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {readTaskJournalSummary} from '../src/core/task-journal-read.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const path of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql'])db.exec(readFileSync(new URL('../evaluation/'+path,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 const journal=createTaskJournal(db);
 journal.create(scope,{steps:[{id:'research',capability:'research',action:'research.synthesize',dependsOn:[]},{id:'forge',capability:'forge',action:'forge.merge',dependsOn:['research']}]});
 journal.create({userId:'u2',workspaceId:'w2',taskId:'t2'},{steps:[{id:'other',capability:'agent',action:'agent.plan',dependsOn:[]}]});
 let reads=0;
 const adapter={prepare(sql){reads++;assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})};}};}};
 const append=(type,stepId,fields={})=>{const expectedRevision=journal.read(scope).revision;return journal.append(scope,'event'+expectedRevision,{taskId:scope.taskId,expectedRevision,type,stepId,...fields});};
 const read=()=>readTaskJournalSummary(adapter,scope);
 return {db,adapter,read,append,reads:()=>reads};
}
test('one bounded read returns pending, running and awaiting approval from real journal',async t=>{
 const f=fixture(t);assert.equal((await f.read()).status,'pending');
 f.append('start','research',{runId:'secret-run',admissionRef:'secret-admission'});assert.equal((await f.read()).status,'running');
 f.append('finish','research',{runId:'secret-run',receiptRef:'secret-receipt',outcome:'succeeded'});
 f.append('wait_for_approval','forge');const summary=await f.read();assert.equal(summary.status,'awaiting_approval');assert.equal(summary.revision,3);
 assert.deepEqual(summary.steps,[{id:'research',capability:'research',status:'succeeded'},{id:'forge',capability:'forge',status:'awaiting_approval'}]);
 assert.doesNotMatch(JSON.stringify(summary),/secret|forge\.merge|approvalRef/);assert.ok(Object.isFrozen(summary.steps[0]));assert.equal(f.reads(),3);
});
test('scope isolates owner, workspace and task; invalid scope never reads storage',async t=>{
 const f=fixture(t);for(const s of [{...scope,userId:'u2'},{...scope,workspaceId:'w2'},{...scope,taskId:'t2'}])assert.equal(await readTaskJournalSummary(f.adapter,s),null);
 const before=f.reads();await assert.rejects(readTaskJournalSummary(f.adapter,{...scope,userId:"u1' OR 1=1"}),/invalid_journal_scope/);assert.equal(f.reads(),before);
});
test('uncertain outcome and cancellation remain distinct',async t=>{
 const f=fixture(t);f.append('start','research',{runId:'run',admissionRef:'admit'});f.append('cancel_requested');assert.equal((await f.read()).status,'stopping');
 f.append('finish','research',{runId:'run',receiptRef:'receipt',outcome:'uncertain'});const result=await f.read();assert.equal(result.status,'reconciliation_required');assert.equal(result.steps[1].status,'blocked');
});
test('missing event or malformed event fails closed; missing task returns null',async t=>{
 const f=fixture(t);f.append('start','research',{runId:'run',admissionRef:'admit'});
 f.db.exec("UPDATE core_task_events SET event_json='{}' WHERE task_id='t1'");await assert.rejects(f.read(),/invalid_journal_event/);
 f.db.exec("DELETE FROM core_task_events WHERE task_id='t1'");await assert.rejects(f.read(),/journal_inconsistent/);
 f.db.exec("DELETE FROM core_tasks WHERE id='t1'");assert.equal(await f.read(),null);
});
test('failed and oversized query results cannot masquerade as empty history',async()=>{
 for(const result of [{success:false,results:[]},{success:true,results:Array(513).fill({})}]){
  const db={prepare:()=>({bind:()=>({all:async()=>result})})};await assert.rejects(readTaskJournalSummary(db,scope),/journal_read_unavailable/);
 }
});

test('task detail reads a real owner journal and shares the Tasks rate limit',async t=>{
 const f=fixture(t);f.append('start','research',{runId:'secret-run',admissionRef:'secret-admission'});
 const keys=[];const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:f.adapter,CHAT_LIMITER:{limit:async({key})=>{keys.push(key);return {success:true};}}};
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 const request=new Request('https://example.test/api/core/tasks/detail?workspaceId=w1&taskId=t1');
 const read=owner=>handleCoreTaskDetail(request,env,{getSession:async()=>({id:owner})});
 const response=await read('u1');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const data=await response.json();assert.equal(data.version,1);assert.equal(data.task.status,'running');assert.doesNotMatch(JSON.stringify(data),/secret|admissionRef/);
 const other=await read('u2');assert.equal(other.status,404);assert.deepEqual(keys,['core-tasks:u1','core-tasks:u2']);
 const denied=await handleCoreTaskDetail(request,env,{getSession:async()=>null});assert.equal(denied.status,401);assert.equal(f.reads(),2);
});
test('disabled flags, invalid query, method and rate limit stop before journal access',async()=>{
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 let sessions=0,reads=0;const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:{prepare(){reads++;throw Error('unexpected read');}},CHAT_LIMITER:{limit:async()=>({success:false})}};
 const opts={getSession:async()=>{sessions++;return {id:'u1'};}};
 const base='https://example.test/api/core/tasks/detail';const url=base+'?workspaceId=w1&taskId=t1';
 for(const flag of ['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED'])assert.equal((await handleCoreTaskDetail(new Request(url),{...env,[flag]:undefined},opts)).status,404);
 assert.equal((await handleCoreTaskDetail(new Request(url,{method:'POST'}),env,opts)).status,405);
 for(const suffix of ['', '?workspaceId=w1&workspaceId=w2','?workspaceId=w1&taskId=t1&userId=u2','?workspaceId=%20&taskId=t1'])assert.equal((await handleCoreTaskDetail(new Request(base+suffix),env,opts)).status,400);
 assert.equal(sessions,0);assert.equal((await handleCoreTaskDetail(new Request(url),env,opts)).status,429);assert.equal(sessions,1);assert.equal(reads,0);
});
test('journal failure is not reported as a missing task or leaked SQL',async()=>{
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:{prepare(){throw Error('private SQL detail');}},CHAT_LIMITER:{limit:async()=>({success:true})}};
 const response=await handleCoreTaskDetail(new Request('https://example.test/api/core/tasks/detail?workspaceId=w1&taskId=t1'),env,{getSession:async()=>({id:'u1'})});
 assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/private SQL detail/);
});


test('task detail suppresses private journal after session change during request',async t=>{
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 for(const [after,status] of [[null,401],[{id:'u2'},401],[new Error('private session failure'),503]]){
  const f=fixture(t);let actor={id:'u1'};
  f.append('start','research',{runId:'secret-run',admissionRef:'secret-admission'});
  const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:f.adapter,CHAT_LIMITER:{limit:async()=>{actor=after;return {success:true};}}};
  const response=await handleCoreTaskDetail(new Request('https://example.test/api/core/tasks/detail?workspaceId=w1&taskId=t1'),env,{getSession:async()=>{if(actor instanceof Error)throw actor;return actor;}});
  assert.equal(response.status,status);assert.equal(response.headers.get('cache-control'),'no-store');
  const body=await response.json();assert.equal(body.task,undefined);assert.doesNotMatch(JSON.stringify(body),/private session failure|secret-run/);
  assert.equal(f.reads(),0);
 }
});

test('detail cannot switch owner after rate limiting even if session object mutates',async t=>{
 const f=fixture(t),actor={id:'u1'},keys=[];
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:f.adapter,CHAT_LIMITER:{limit:async({key})=>{keys.push(key);actor.id='u2';return {success:true};}}};
 const response=await handleCoreTaskDetail(new Request('https://example.test/api/core/tasks/detail?workspaceId=w2&taskId=t2'),env,{getSession:async()=>actor});
 assert.equal(response.status,401);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).task,undefined);assert.deepEqual(keys,['core-tasks:u1']);assert.equal(f.reads(),0);
});
test('detail cannot return original task after in-place session mutation during query',async t=>{
 const f=fixture(t),actor={id:'u1'};const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 const DB={prepare(sql){return {bind(...args){assert.deepEqual(args,['u1','w1','t1']);return {async all(){const rows=await f.adapter.prepare(sql).bind(...args).all();actor.id='u2';return rows;}};}};}};
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB,CHAT_LIMITER:{limit:async()=>({success:true})}};
 const response=await handleCoreTaskDetail(new Request('https://example.test/api/core/tasks/detail?workspaceId=w1&taskId=t1'),env,{getSession:async()=>actor});
 assert.equal(response.status,401);assert.equal((await response.json()).task,undefined);assert.equal(f.reads(),1);
});

test('opt-in journal readiness is derived from a single snapshot without changing legacy shape',async t=>{
 const f=fixture(t);
 const read=()=>readTaskJournalSummary(f.adapter,scope,{includeReadiness:true});
 const pending=await read();
 assert.deepEqual(pending.dependencyReadiness.readyStepIds,['research']);
 assert.deepEqual(pending.dependencyReadiness.waitingDependencyStepIds,['forge']);
 assert.equal(pending.dependencyReadiness.executionAuthorized,false);
 assert.equal(pending.dependencyReadiness.revision,pending.revision);
 assert.equal(f.reads(),1);
 assert.equal((await f.read()).dependencyReadiness,undefined);
 f.append('start','research',{runId:'fixture-run',admissionRef:'fixture-admission'});
 const running=await read();
 assert.deepEqual(running.dependencyReadiness.runningStepIds,['research']);
 assert.deepEqual(running.dependencyReadiness.readyStepIds,[]);
 f.append('finish','research',{runId:'fixture-run',receiptRef:'fixture-receipt',outcome:'succeeded'});
 f.append('wait_for_approval','forge');
 const waiting=await read();
 assert.deepEqual(waiting.dependencyReadiness.awaitingApprovalStepIds,['forge']);
 assert.deepEqual(waiting.dependencyReadiness.readyStepIds,[]);
 assert.doesNotMatch(JSON.stringify(waiting),/fixture-run|fixture-admission|fixture-receipt|forge\.merge/);
 assert.equal(f.reads(),4);
});
test('opt-in detail keeps ownership, noncacheability and parameter validation',async t=>{
 const f=fixture(t);
 const {handleCoreTaskDetail}=await import('../src/core/task-journal-route.js');
 const env={BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',DB:f.adapter,CHAT_LIMITER:{limit:async()=>({success:true})}};
 const base='https://example.test/api/core/tasks/detail?workspaceId=w1&taskId=t1';
 const read=(url,owner)=>handleCoreTaskDetail(new Request(url),env,{getSession:async()=>owner?{id:owner}:null});
 const r=await read(base+'&include=readiness','u1');
 assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
 assert.deepEqual((await r.json()).task.dependencyReadiness.readyStepIds,['research']);
 assert.equal((await read(base+'&include=readiness','u2')).status,404);
 assert.equal((await read(base+'&include=readiness',null)).status,401);
 const before=f.reads();
 for(const suffix of ['&include=other','&include=readiness&include=readiness','&include=readiness&userId=u2']){
  assert.equal((await read(base+suffix,'u1')).status,400);
 }
 assert.equal(f.reads(),before);
 const old=await read(base,'u1');
 assert.equal((await old.json()).task.dependencyReadiness,undefined);
});

test('persisted readiness separates generic journal candidates from dedicated actions',async t=>{
 const f=fixture(t);
 const read=()=>readTaskJournalSummary(f.adapter,scope,{includeReadiness:true});
 const initial=(await read()).dependencyReadiness;
 assert.deepEqual(initial.genericStartCandidateStepIds,['research']);
 f.append('start','research',{runId:'run-r',admissionRef:'admit-r'});
 assert.equal((await read()).dependencyReadiness.genericStartBlock,'run_in_progress');
 f.append('finish','research',{runId:'run-r',receiptRef:'receipt-r',outcome:'succeeded'});
 const ready=(await read()).dependencyReadiness;
 assert.deepEqual(ready.readyStepIds,['forge']);
 assert.deepEqual(ready.dedicatedAdapterStepIds,['forge']);
 assert.deepEqual(ready.genericStartCandidateStepIds,[]);
 assert.equal(ready.executionAuthorized,false);
});
