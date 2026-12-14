import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {recordLocalOpenAIDispatchIntent,createLocalOpenAIDispatchReceipts} from '../evaluation/core-local-openai-dispatch.js';
import {createLocalJournalRecoveryBridge} from '../evaluation/core-local-journal-recovery-bridge.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'}, keys=Object.values(scope);
const day='2026-12-05',model='fixture-luna',projectRef='proj_fixture',units=10,pricing='a'.repeat(64),nonce='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const op='task-budget:'+hash(['core-budget-operation-v1',...keys,'chat',0]);
const binding=hash(['core-budget-intent-v1',op,'chat.answer',day,'openai',model,units]);
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user',account=pool+':account:'+hash([day,'user:u1','fixture']);
const marker=global+':receipt:v2:'+nonce+':'+hash(['provider-reservation-v2',day,[global,pool,account],units,nonce]);
function fixture(t,{accepted=true,stopping=true,enabled=true}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1');");
 for(const path of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql'])db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1);");
 const journal=createTaskJournal(db,{budgetRegistry:{get:key=>({key,maxCostMicroUsd:10})},localReservedStartGuard:(s,state,event)=>{
   const claim=db.prepare('SELECT * FROM core_task_budget_reservations WHERE operation_key=?').get(op);
   recordLocalOpenAIDispatchIntent(db,{operationKey:op},event,claim,{projectRef,inputBound:6,outputBound:4},[1000000n,1000000n]);return true;
 }});
 journal.create(scope,{steps:[{id:'chat',capability:'chat',action:'chat.answer',dependsOn:[]}]});
 // Synthetic held reservation, not a test of the reservation-admission writer.
 db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...keys,'chat',0,op,binding,day,'openai',model,units,marker,'r1',pricing);
 for(const subject of [global,pool,account,marker])db.prepare('INSERT INTO daily_usage(day,subject,units,updated_at) VALUES(?,?,?,?)').run(day,subject,units,1);
 journal.appendReservedStart(scope,'start',{taskId:'t1',expectedRevision:0,type:'start',stepId:'chat',runId:'run1',admissionRef:op});
 const dispatch=()=>db.prepare('SELECT * FROM core_local_openai_dispatches').get();
 if(accepted)createLocalOpenAIDispatchReceipts(db,{projectRef}).recordAcceptance(session,{workspaceId:'w1',taskId:'t1',runId:'run1',operationKey:op},{projectRef,object:'response',model,correlation:dispatch().correlation,id:'resp_fixture'});
 if(stopping)journal.append(scope,'stop',{taskId:'t1',expectedRevision:1,type:'cancel_requested'});
 let allowed=true,hook=()=>{},calls=0;const env={BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:enabled?'true':'false',BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:projectRef,BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'};
 const bridge=createLocalJournalRecoveryBridge(db,env,{usageSalt:'fixture',authenticateSession:s=>allowed&&s.userId==='u1'&&s.workspaceId==='w1'&&s.taskId==='t1',fetchImpl:async(url,opts)=>{
   calls++;assert.equal(url,'https://api.openai.com/v1/responses/resp_fixture');assert.equal(opts.method,'GET');const d=dispatch();await hook();return Response.json({object:'response',id:d.response_id,model,status:'cancelled',metadata:{bor_dispatch_correlation:d.correlation},usage:{input_tokens:3,output_tokens:1,total_tokens:4}});
 }});
 const state=()=>journal.read(scope),target=()=>({workspaceId:'w1',taskId:'t1',expectedRevision:state().revision});
 const counters=()=>db.prepare('SELECT * FROM daily_usage ORDER BY subject').all();const before=counters();
 const unchanged=()=>{assert.deepEqual(counters(),before);assert.equal(db.prepare('SELECT count(*) n FROM core_task_budget_settlements').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM core_task_budget_cancellation_releases').get().n,0);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);};
 return {db,env,bridge,state,target,unchanged,calls:()=>calls,deny:()=>{allowed=false},hook:x=>{hook=x}};
}
const unavailable={status:'evidence_unavailable',authorization:'not_granted'};
test('actual journal and persisted receipt, accepted cancellation observed; no settlement',async t=>{const f=fixture(t),before=f.state();const r=await f.bridge.inspectStoppingProvider(session,f.target());assert.equal(r.status,'provider_cancelled_usage_observed');assert.equal(r.budget,'held');assert.equal(r.authorization,'not_granted');assert.deepEqual(r.usage,{inputTokens:3,outputTokens:1,totalTokens:4});assert.equal(f.calls(),1);assert.deepEqual(f.state(),before);assert.equal(Object.hasOwn(f.bridge,'releaseCancelled'),false);f.unchanged()});
test('default off does not read provider',async t=>{const f=fixture(t,{enabled:false});assert.deepEqual(await f.bridge.inspectStoppingProvider(session,f.target()),unavailable);assert.equal(f.calls(),0);f.unchanged()});
test('wrong owner, stale revision, denied session cannot read',async t=>{const f=fixture(t);assert.deepEqual(await f.bridge.inspectStoppingProvider({id:'u2'},f.target()),unavailable);assert.deepEqual(await f.bridge.inspectStoppingProvider(session,{...f.target(),expectedRevision:0}),unavailable);f.deny();assert.deepEqual(await f.bridge.inspectStoppingProvider(session,f.target()),unavailable);assert.equal(f.calls(),0);f.unchanged()});
test('unaccepted intent retains hold without provider read',async t=>{const f=fixture(t,{accepted:false});const r=await f.bridge.inspectStoppingProvider(session,f.target());assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(f.calls(),0);f.unchanged()});
test('late auth revocation discards evidence',async t=>{const f=fixture(t);f.hook(()=>f.deny());assert.deepEqual(await f.bridge.inspectStoppingProvider(session,f.target()),unavailable);assert.equal(f.calls(),1);f.unchanged()});
test('late dispatch receipt mutation invalidates observation',async t=>{const f=fixture(t);f.hook(()=>f.db.exec("UPDATE core_local_openai_dispatches SET response_id='resp_changed'"));const r=await f.bridge.inspectStoppingProvider(session,f.target());assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(f.calls(),1);f.unchanged()});
test('context marker rejects generic evidence lookup',async t=>{const f=fixture(t);f.db.exec('CREATE TABLE core_model_context_grants(operation_key TEXT PRIMARY KEY)');f.db.prepare('INSERT INTO core_model_context_grants VALUES(?)').run(op);const r=await f.bridge.inspectStoppingProvider(session,f.target());assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(f.calls(),0);f.unchanged()});
test('running task is not a cancellation lookup',async t=>{const f=fixture(t,{stopping:false});const r=await f.bridge.inspectStoppingProvider(session,f.target());assert.equal(r.status,'await_execution_evidence');assert.equal(r.budget,'held');assert.equal(f.calls(),0);f.unchanged()});
