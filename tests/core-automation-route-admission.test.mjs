import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {handleD1AutomationRoute} from '../src/core/automation/core-d1-automation-route.js';
import {maybeHandleAutomationHttp,maybeHandleAutomationScheduled,AUTOMATION_REVIEW_CRON} from '../src/core/automation-runtime.js';
import {handleCoreTasksRequest} from '../src/core/task-view.js';
import {handleCoreTaskDetail} from '../src/core/task-journal-route.js';
import {enqueueD1AutomationReview} from '../src/core/automation/core-d1-automation-enqueue.js';
const origin='https://fixture.invalid',token='A'.repeat(43),hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const p of ['migrations/0001_auth_and_chat.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql'])raw.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 const at=raw.prepare('SELECT unixepoch() AS t').get().t,now=()=>at;
 for(const u of ['owner','other']){raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(u,u+'@example.invalid',at-100,at-100);raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(u+'-w',u,'fixture',at-100);}
 raw.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(token),'owner',at+600,at-100);
 let reads=0,batches=0,limitHook=()=>{};const keys=[];
 const DB={prepare(sql){return {bind(...args){return {sql,args,async first(){reads++;return raw.prepare(sql).get(...args)??null;},async all(){reads++;return {success:true,results:raw.prepare(sql).all(...args)};}};}};},async batch(items){batches++;raw.exec('BEGIN IMMEDIATE');try{const result=items.map(({sql,args})=>{const stmt=raw.prepare(sql);if(/^SELECT/i.test(sql))return {success:true,results:stmt.all(...args)};stmt.run(...args);return {success:true};});raw.exec('COMMIT');return result;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 const env={DB,BOR_CORE_AUTOMATIONS_ENABLED:'true',CHAT_LIMITER:{async limit({key}){keys.push(key);limitHook();return {success:true};}}};
 const call=(action,input)=>handleD1AutomationRoute(new Request(origin+'/api/core/automations/'+action,{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+token,'Content-Type':'application/json'},body:JSON.stringify(input)}),env,{now});
 const input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:0,intervalSeconds:60,firstDue:at+120,expiresAt:at+500};
 const scope={userId:'owner',workspaceId:'owner-w',scheduleId:'s1'};
 // Seed a due review, then exercise real enqueue rather than fabricating its journal.
 const due=at-1;
 async function pending(){
  raw.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('owner','owner-w','s1',1,'old-ref',60,due);
  raw.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('owner','owner-w','s1',1,'old-ref',60,at-100,due,at+500);
  assert.equal((await enqueueD1AutomationReview(DB,scope,{expectedVersion:1,expectedDue:due,now:at})).replayed,false);
 }
 const snapshot=()=>['core_automation_consent_proposals','core_automation_consent_receipts','core_automation_schedules','core_automation_consents','core_automation_occurrences','core_tasks','core_task_journals','core_task_events'].map(table=>raw.prepare('SELECT * FROM '+table+' ORDER BY 1').all());
 return {raw,env,now,call,input,scope,due,pending,snapshot,keys,batches:()=>batches,reads:()=>reads,change:f=>{limitHook=f;},drift:()=>raw.prepare('UPDATE sessions SET expires_at=expires_at+1 WHERE token_hash=?').run(hash(token))};
}
test('stable admitted session can prepare and confirm one zero-cost schedule',async t=>{
 const f=fixture(t),p=await f.call('prepare',f.input);assert.equal(p.status,200);const proposal=(await p.json()).result;assert.equal(proposal.maxCostMicroUsd,0);
 const input={...f.input,consentRef:proposal.consentRef,confirmed:true};assert.equal((await f.call('confirm',input)).status,200);assert.equal((await f.call('confirm',input)).status,409);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM core_automation_schedules').get().n,1);assert.ok(f.keys.every(k=>k==='core-automations:owner'));
});
test('stable admitted session acknowledges real queued journal and revokes schedule',async t=>{
 const f=fixture(t);await f.pending();const input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:1};const ack=await f.call('acknowledge',{...input,expectedDue:f.due});assert.equal(ack.status,200);assert.equal((await ack.json()).result.status,'succeeded');
 const revoke=await f.call('revoke',input);assert.equal(revoke.status,200);assert.equal((await revoke.json()).result.revoked,true);assert.equal(f.raw.prepare('SELECT revision FROM core_task_journals').get().revision,2);assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
});
for(const action of ['prepare','confirm','acknowledge','revoke'])test('HTTP '+action+' refuses session expiry drift before any mutation',async t=>{
 const f=fixture(t);let input=f.input;if(action==='confirm'){const proposal=(await (await f.call('prepare',input)).json()).result;input={...input,consentRef:proposal.consentRef,confirmed:true};}if(action==='acknowledge'||action==='revoke'){await f.pending();input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:1,...(action==='acknowledge'?{expectedDue:f.due}:{})};}
 const before=f.snapshot(),batches=f.batches(),reads=f.reads();f.change(f.drift);const response=await f.call(action,input);assert.equal(response.status,409);assert.deepEqual(f.snapshot(),before);assert.equal(f.batches(),batches);assert.equal(f.reads()-reads,2);assert.equal((await response.json()).result,undefined);
});
test('limiter owner cannot be exchanged for another workspace owner mid-request',async t=>{
 const f=fixture(t),before=f.snapshot();f.change(()=>f.raw.prepare('UPDATE sessions SET user_id=? WHERE token_hash=?').run('other',hash(token)));
 const response=await f.call('prepare',{...f.input,workspaceId:'other-w'});assert.equal(response.status,409);assert.deepEqual(f.keys,['core-automations:owner']);assert.equal(f.batches(),0);assert.deepEqual(f.snapshot(),before);
});

test('runtime cron and shared Tasks agree on owner-scoped Automation review lifecycle',async t=>{
 const f=fixture(t);
 for(const p of ['core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql'])f.raw.exec(readFileSync(new URL('../evaluation/'+p,import.meta.url),'utf8'));
 const at=f.now();
 for(const owner of ['owner','other']){
  f.raw.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run(owner,owner+'-w','s1',1,'ref:'+owner,60,at-1);
  f.raw.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run(owner,owner+'-w','s1',1,'ref:'+owner,60,at-100,at-1,at+500);
 }
 Object.assign(f.env,{BOR_CORE_AUTOMATION_TICK_ENABLED:'true',BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'});
 const jobs=[];assert.equal(maybeHandleAutomationScheduled({cron:AUTOMATION_REVIEW_CRON},f.env,{waitUntil:p=>jobs.push(p)},{now:f.now}),true);assert.equal(jobs.length,1);assert.equal((await jobs[0]).created,2);
 const read=async(owner)=>{
  const opts={getSession:async()=>({id:owner}),now:f.now};
  const a=await maybeHandleAutomationHttp(new Request(origin+'/api/core/automations/list'),f.env,opts),b=await handleCoreTasksRequest(new Request(origin+'/api/core/tasks'),f.env,opts);
  assert.equal(a.status,200);assert.equal(b.status,200);const list=(await a.json()).schedules,task=(await b.json()).tasks;
  assert.equal(list.length,1);assert.equal(task.length,1);assert.equal(task[0].id,list[0].latestReview.taskId);assert.equal(task[0].status,list[0].latestReview.status);assert.equal(task[0].capability,'automations');
  const detail=await handleCoreTaskDetail(new Request(origin+'/api/core/tasks/detail?workspaceId='+task[0].workspaceId+'&taskId='+task[0].id),f.env,opts);
  assert.equal(detail.status,200);assert.equal((await detail.json()).task.status,task[0].status);return task[0];
 };
 const own=await read('owner'),foreign=await read('other');assert.equal(own.status,'pending');assert.equal(foreign.status,'pending');assert.notEqual(own.id,foreign.id);
 const denied=await handleCoreTaskDetail(new Request(origin+'/api/core/tasks/detail?workspaceId='+foreign.workspaceId+'&taskId='+foreign.id),f.env,{getSession:async()=>({id:'owner'})});assert.equal(denied.status,404);
 const input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:1,expectedDue:at-1};assert.equal((await f.call('acknowledge',input)).status,200);
 assert.equal((await read('owner')).status,'succeeded');assert.equal((await read('other')).status,'pending');assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('Automation list uses bounded bulk Dispatcher observation and retains exact task handoff',async t=>{
 const f=fixture(t);await f.pending();
 const at=f.now();
 // The first nine workspace picker rows contain no schedules. The live
 // authorization query must also cover scheduled workspaces off that page.
 for(let i=0;i<9;i++)f.raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('owner-a'+i,'owner','Earlier '+i,at-100);
 for(let i=0;i<9;i++){
  const w='owner-z'+i;
  f.raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(w,'owner','Fixture '+i,at-100);
  f.raw.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('owner',w,'s1',1,'ref-'+i,60,at-1);
  f.raw.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('owner',w,'s1',1,'ref-'+i,60,at-100,at-1,at+500);
 }
 f.raw.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('other','other-w','foreign-schedule',1,'foreign-ref',60,at-1);
 f.raw.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('other','other-w','foreign-schedule',1,'foreign-ref',60,at-100,at-1,at+500);
 const before=f.snapshot(),reads=f.reads(),batches=f.batches();let auth=0;
 const res=await maybeHandleAutomationHttp(new Request(origin+'/api/core/automations/list'),f.env,{getSession:async()=>{auth++;return {id:'owner'};},now:f.now});
 assert.equal(res.status,200);const list=await res.json();
 assert.equal(list.schedules.length,8);assert.equal(list.truncated,true);
 assert.equal(list.workspaces.length,8);assert.equal(list.workspacesTruncated,true);
 assert.ok(list.workspaces.every(row=>row.id.startsWith('owner-a')));
 assert.ok(list.schedules.every(row=>row.workspaceId.startsWith('owner-')));
 assert.equal(list.schedules[0].latestReview.status,'pending');
 assert.equal(list.schedules[0].latestReview.taskId,f.raw.prepare('SELECT task_id FROM core_automation_occurrences').get().task_id);
 assert.equal(f.reads()-reads,2);assert.equal(auth,6);assert.equal(f.batches(),batches);assert.deepEqual(f.snapshot(),before);
});
test('Automation list withholds all review results when session is revoked during Dispatcher observation',async t=>{
 const f=fixture(t);await f.pending();let auth=0;
 const before=f.snapshot();
 const res=await maybeHandleAutomationHttp(new Request(origin+'/api/core/automations/list'),f.env,{getSession:async()=>++auth<4?{id:'owner'}:null,now:f.now});
 assert.equal(res.status,401);assert.equal((await res.json()).schedules,undefined);assert.deepEqual(f.snapshot(),before);
});
test('Automation list withholds review results when the workspace disappears during Dispatcher observation',async t=>{
 const f=fixture(t);await f.pending();let auth=0;
 const res=await maybeHandleAutomationHttp(new Request(origin+'/api/core/automations/list'),f.env,{getSession:async()=>{
  if(++auth===4)f.raw.prepare('DELETE FROM core_workspaces WHERE id=?').run('owner-w');
  return {id:'owner'};
 },now:f.now});
 assert.equal(res.status,503);assert.equal((await res.json()).schedules,undefined);
});
