import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createLocalBudgetRecovery} from '../evaluation/core-local-budget-recovery.js';
import {createLocalTaskReservation} from '../evaluation/core-local-task-reservation.js';
import {createLocalReservedStart} from '../evaluation/core-local-admission-audit.js';
import {createLocalTaskCompletion} from '../evaluation/core-local-task-completion.js';
import {createLocalOpenAIDispatchReceipts} from '../evaluation/core-local-openai-dispatch.js';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';
import {createLocalJournalRecoveryBridge} from '../evaluation/core-local-journal-recovery-bridge.js';
import {readD1RecoverySnapshot} from '../src/core/task-recovery-snapshot.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'};
const steps=[{id:'memory',capability:'memory',action:'memory.read',dependsOn:[]},{id:'chat',capability:'chat',action:'chat.answer',dependsOn:['memory']}];
const registry=createCoreRegistry(steps.map(s=>({key:s.action,effect:'read',dataClass:'private',permission:s.action,inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:s.id==='chat'?10:0})));
function fixture(t,{pinnedCost=10,quote=10,projectRef='fixture-project'}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1');");
 for(const n of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql'])db.exec(readFileSync(new URL('../'+n,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','Fixture',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1);");
 const pinnedRegistry=createCoreRegistry(steps.map(s=>({...registry.get(s.action),maxCostMicroUsd:s.id==='chat'?pinnedCost:0})));
 const journal=createTaskJournal(db,{budgetRegistry:pinnedRegistry});journal.create(scope,{steps});
 const state=()=>journal.read(scope),target=()=>({workspaceId:'w1',taskId:'t1',stepId:'chat',requestId:'r1',expectedRevision:state().revision});
 const event=(type,patch={})=>({taskId:'t1',expectedRevision:state().revision,type,...patch});
 const append=(type,patch)=>journal.append(scope,'e'+(state().revision+1),event(type,patch));
 const start=(stepId)=>append('start',{stepId,runId:'run-'+stepId,admissionRef:'admit-'+stepId});
 const finish=(stepId)=>append('finish',{stepId,runId:'run-'+stepId,receiptRef:'receipt-'+stepId,outcome:'succeeded'});
 start('memory');finish('memory');
 const config={registry,inspector:{inspect({state,stepId}){return {taskId:state.taskId,stepId,expectedRevision:state.revision,status:'admission_required',selection:{status:'candidate',requiresReservation:true,provider:'openai',modelId:'fixture-luna',estimatedCostMicroUsd:quote}}}},readPolicyInputs(){return {channel:'api',deadlineAt:1000,maxCostMicroUsd:20,maxSteps:2,allowedPermissions:steps.map(s=>s.action),candidates:[],remainingMicroUsd:20}},clock:()=>100,lunaModelId:'fixture-luna',rateVersion:'r1',rates:[1000000n,1000000n],budgetEnv:{USAGE_SALT:'fixture',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.001',BOR_LUNA_TEXT_POOL_USER:'0.001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.0001',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.0005'}};
 const reserve=()=>createLocalTaskReservation(db,config).reserve(session,target());
 const record=()=>createLocalReservedStart(db,{...config,dispatchEvidence:{projectRef,inputBound:6,outputBound:4}}).record(session,target());
 const accept=()=>{const row=db.prepare('SELECT * FROM core_local_openai_dispatches').get();return createLocalOpenAIDispatchReceipts(db,{projectRef}).recordAcceptance(session,{...target(),runId:row.run_id,operationKey:row.operation_key},{projectRef:row.project_ref,object:'response',model:row.model_id,correlation:row.correlation,id:'resp_fixture'});};
 const claim=()=>db.prepare('SELECT * FROM core_task_budget_reservations').get(),counters=()=>db.prepare('SELECT subject,units FROM daily_usage ORDER BY subject').all();
 const recovery=providerEvidence=>createLocalBudgetRecovery(db,{usageSalt:'fixture',providerEvidence});
 const stop=()=>append('cancel_requested');
 const check=()=>{assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,state().revision);};
 return {db,journal,state,target,event,start,finish,reserve,record,accept,claim,counters,recovery,stop,check};
}
const observed=()=>({providerStatus:'cancelled',status:'terminal_usage_observed',usage:{inputTokens:3,outputTokens:1,totalTokens:4}});
test('paid generic start cannot bypass a stored policy even on a different journal instance',t=>{const f=fixture(t);const before=f.state();assert.throws(()=>f.start('chat'),/reserved_budget_adapter_required/);assert.throws(()=>createTaskJournal(f.db).append(scope,'raw',f.event('start',{stepId:'chat',runId:'raw',admissionRef:'raw'})),/reserved_budget_adapter_required/);assert.deepEqual(f.state(),before);assert.deepEqual(f.counters(),[]);f.check();});
test('unclassified budget-enabled journal fails closed while reads and cancellation remain available',t=>{const f=fixture(t);f.db.exec('DELETE FROM core_task_budget_policies');assert.throws(()=>f.start('chat'),/journal_budget_policy_required/);f.stop();assert.equal(f.state().status,'cancelled');f.check();});
test('same-revision plan drift blocks generic writes',t=>{const f=fixture(t);f.db.exec("UPDATE core_task_journals SET plan_json=replace(plan_json,'chat.answer','chat.other')");assert.throws(()=>f.start('chat'),/journal_budget_policy_changed/);f.check();});
test('recorded reservation requires guarded start, replay, and completion',async t=>{const f=fixture(t);await f.reserve();const before=f.counters();assert.throws(()=>f.start('chat'),/reserved_budget_adapter_required/);f.record();f.accept();const running=f.state(),step=running.steps.find(s=>s.id==='chat'),row=f.db.prepare('SELECT event_id,event_json FROM core_task_events WHERE revision=?').get(running.revision);assert.throws(()=>f.journal.append(scope,row.event_id,JSON.parse(row.event_json)),/reserved_budget_adapter_required/);const finish=f.event('finish',{stepId:'chat',runId:step.runId,receiptRef:'raw',outcome:'succeeded'});assert.throws(()=>f.journal.append(scope,'raw-finish',finish),/reserved_budget_adapter_required/);assert.throws(()=>createTaskJournal(f.db,{localReservedFinishGuard:()=>true}).appendReservedFinish(scope,'raw-guard',finish),/reserved_budget_completion_required/);assert.deepEqual(f.state(),running);assert.deepEqual(f.counters(),before);assert.equal((await createLocalTaskCompletion(f.db,{verifyOutcome:async b=>({...b,verified:true,outcome:'succeeded',evidenceRef:'fixture'})}).record(session,f.target())).status,'succeeded');f.check();});
for(const response of [null,'resp_conflict'])test('pre-start refund rejects dispatch row: '+(response?'accepted':'unaccepted'),async t=>{const f=fixture(t);await f.reserve();const c=f.claim();f.db.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,?)').run(c.operation_key,'conflict',c.binding_digest,c.pricing_digest,c.model_id,'fixture-project','a'.repeat(64),6,4,response);f.stop();const before=f.counters(),r=f.recovery();assert.equal(r.inspect(session,f.target()).status,'reconciliation_required');assert.throws(()=>r.releaseCancelled(session,f.target()),/cancellation_release_unavailable/);assert.deepEqual(f.counters(),before);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_budget_cancellation_releases').get().n,0);f.check();});
test('dispatch inserted during release rolls back the entire refund',async t=>{const f=fixture(t);await f.reserve();f.stop();const before=f.counters();f.db.exec("CREATE TRIGGER inject_dispatch AFTER INSERT ON core_task_budget_cancellation_releases BEGIN INSERT INTO core_local_openai_dispatches SELECT operation_key,'conflict',binding_digest,pricing_digest,model_id,'fixture-project','"+'a'.repeat(64)+"',6,4,NULL FROM core_task_budget_reservations; END;");assert.throws(()=>f.recovery().releaseCancelled(session,f.target()),/cancellation_dispatch_conflict/);assert.deepEqual(f.counters(),before);assert.equal(f.db.prepare('SELECT count(*) n FROM core_local_openai_dispatches').get().n,0);f.check();});
for(const [label,sql] of [['plan',"UPDATE core_task_journals SET plan_json=replace(plan_json,'memory.read','memory.other')"],['event',"UPDATE core_task_events SET event_id='changed' WHERE revision=1"],['dispatch',"UPDATE core_local_openai_dispatches SET response_id='resp_changed'"],['bounds','UPDATE core_local_openai_dispatches SET input_bound=7']])test('recovery rejects same-revision '+label+' drift during verifier',async t=>{const f=fixture(t);await f.reserve();f.record();f.accept();f.stop();const before=f.counters();const r=f.recovery({inspect:async()=>{f.db.exec(sql);return observed();}});const result=await r.inspectStoppingProvider(session,f.target());assert.equal(result.status,'await_cancellation_evidence');assert.equal(result.budget,'held');assert.deepEqual(f.counters(),before);f.check();});
test('recovery does not call verifier before acceptance and rejects usage outside bounds',async t=>{const f=fixture(t);await f.reserve();f.record();f.stop();let calls=0;const r=f.recovery({inspect:async()=>{calls++;return {providerStatus:'cancelled',status:'terminal_usage_observed',usage:{inputTokens:7,outputTokens:1,totalTokens:8}};}});assert.equal((await r.inspectStoppingProvider(session,f.target())).status,'await_cancellation_evidence');assert.equal(calls,0);f.accept();assert.equal((await r.inspectStoppingProvider(session,f.target())).status,'await_cancellation_evidence');assert.equal(calls,1);assert.equal((await f.recovery({inspect:async()=>observed()}).inspectStoppingProvider(session,f.target())).status,'provider_cancelled_usage_observed');f.check();});

for(const [pinnedCost,quote] of [[0,10],[5,10]])test('reservation cannot exceed persisted cost classification '+pinnedCost,async t=>{const f=fixture(t,{pinnedCost,quote});const before=f.state();await assert.rejects(f.reserve(),/journal_budget_policy_conflict/);assert.deepEqual(f.counters(),[]);assert.equal(f.claim(),undefined);assert.deepEqual(f.state(),before);f.check();});
test('changed plan classification cannot reserve counters',async t=>{const f=fixture(t);f.db.exec("UPDATE core_task_journals SET plan_json=replace(plan_json,'memory.read','memory.other')");await assert.rejects(f.reserve(),/journal_budget_policy_changed/);assert.deepEqual(f.counters(),[]);assert.equal(f.claim(),undefined);f.check();});
test('policy deletion during reservation write rolls back counters and reservation',async t=>{const f=fixture(t);f.db.exec('CREATE TRIGGER remove_policy AFTER INSERT ON core_task_budget_reservations BEGIN DELETE FROM core_task_budget_policies; END;');await assert.rejects(f.reserve(),/journal_budget_policy_changed/);assert.deepEqual(f.counters(),[]);assert.equal(f.claim(),undefined);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_budget_policies').get().n,1);f.check();});

test('generic stopping recovery composes actual scoped reader and provider evidence; stale receipt stays held',async t=>{
 const f=fixture(t);await f.reserve();f.record();f.accept();f.stop();
 const before=f.counters(), dispatch=f.db.prepare('SELECT * FROM core_local_openai_dispatches').get();
 const receipts=createLocalOpenAIDispatchReceipts(f.db,{projectRef:'fixture-project'});
 let calls=0, stale=true;
 const evidence=createOpenAIResponseEvidence({projectRef:'fixture-project',
  readDispatchReceipt:binding=>{const row=receipts.readDispatchReceipt(binding);return stale&&row?{...row,responseId:'resp_stale'}:row;},
  readResponse:async ({responseId})=>{calls++;return {object:'response',id:responseId,model:dispatch.model_id,status:'cancelled',metadata:{bor_dispatch_correlation:dispatch.correlation},usage:{input_tokens:3,output_tokens:1,total_tokens:4}};}});
 const recovery=f.recovery(evidence);
 const rejected=await recovery.inspectStoppingProvider(session,f.target());
 assert.equal(rejected.status,'await_cancellation_evidence');assert.equal(rejected.budget,'held');assert.equal(calls,0);
 stale=false;
 const accepted=await recovery.inspectStoppingProvider(session,f.target());
 assert.equal(accepted.status,'provider_cancelled_usage_observed');assert.equal(accepted.budget,'held');assert.equal(accepted.authorization,'not_granted');assert.equal(calls,1);
 assert.deepEqual(f.counters(),before);f.check();
});

function bridgeFixture(f,{authorize=()=>true,hook=()=>{},enabled=true}={}){
 const env={BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:enabled?'true':'false',BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:'proj_fixture',BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-key'};
 let calls=0,auths=0;
 const bridge=createLocalJournalRecoveryBridge(f.db,env,{usageSalt:'fixture',authenticateSession:async scope=>{auths++;return scope.userId==='u1'&&scope.workspaceId==='w1'&&scope.taskId==='t1'&&await authorize(scope)===true;},fetchImpl:async(url,opts)=>{
  calls++;assert.equal(url,'https://api.openai.com/v1/responses/resp_fixture');assert.equal(opts.method,'GET');
  const row=f.db.prepare('SELECT * FROM core_local_openai_dispatches').get();await hook();
  return Response.json({object:'response',id:row.response_id,model:row.model_id,status:'cancelled',metadata:{bor_dispatch_correlation:row.correlation},usage:{input_tokens:3,output_tokens:1,total_tokens:4}});
 }});
 return {bridge,env,calls:()=>calls,auths:()=>auths};
}
const bridgeUnavailable={status:'evidence_unavailable',authorization:'not_granted'};
async function acceptedStopping(t){
 const f=fixture(t,{projectRef:'proj_fixture'});await f.reserve();f.record();f.accept();f.stop();return f;
}
test('journal bridge observes actual accepted stopping dispatch while preserving all held counters',async t=>{
 const f=await acceptedStopping(t),before=f.counters(),state=f.state(),b=bridgeFixture(f);
 const result=await b.bridge.inspectStoppingProvider(session,f.target());
 assert.equal(result.status,'provider_cancelled_usage_observed');assert.equal(result.budget,'held');assert.equal(result.authorization,'not_granted');assert.equal(b.calls(),1);
 assert.deepEqual(result.usage,{inputTokens:3,outputTokens:1,totalTokens:4});assert.deepEqual(f.state(),state);assert.deepEqual(f.counters(),before);
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_budget_settlements').get().n,0);assert.equal(Object.hasOwn(b.bridge,'releaseCancelled'),false);f.check();
});
test('journal bridge disabled, wrong owner, denied session or stale revision does not read provider',async t=>{
 const f=await acceptedStopping(t),before=f.counters();
 for(const [b,actor,target] of [[bridgeFixture(f,{enabled:false}),session,f.target()],[bridgeFixture(f),{id:'u2'},f.target()],[bridgeFixture(f,{authorize:()=>false}),session,f.target()],[bridgeFixture(f),session,{...f.target(),expectedRevision:0}]]){
  assert.deepEqual(await b.bridge.inspectStoppingProvider(actor,target),bridgeUnavailable);assert.equal(b.calls(),0);
 }
 assert.deepEqual(f.counters(),before);f.check();
});
test('journal bridge has no provider read before persisted acceptance',async t=>{
 const f=fixture(t,{projectRef:'proj_fixture'});await f.reserve();f.record();f.stop();
 const b=bridgeFixture(f),before=f.counters(),r=await b.bridge.inspectStoppingProvider(session,f.target());
 assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(b.calls(),0);assert.deepEqual(f.counters(),before);f.check();
});
test('journal bridge denies output after session revocation during provider read',async t=>{
 const f=await acceptedStopping(t),before=f.counters();let authorized=true;
 const b=bridgeFixture(f,{authorize:()=>authorized,hook:()=>{authorized=false;}});
 assert.deepEqual(await b.bridge.inspectStoppingProvider(session,f.target()),bridgeUnavailable);assert.equal(b.calls(),1);assert.deepEqual(f.counters(),before);f.check();
});
test('journal bridge rejects same-revision persisted receipt drift without releasing reservation',async t=>{
 const f=await acceptedStopping(t),before=f.counters();
 const b=bridgeFixture(f,{hook:()=>f.db.exec("UPDATE core_local_openai_dispatches SET response_id='resp_changed'")});
 const r=await b.bridge.inspectStoppingProvider(session,f.target());
 assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(b.calls(),1);assert.deepEqual(f.counters(),before);f.check();
});
test('journal bridge does not use generic lookup for a context-bound dispatch',async t=>{
 const f=await acceptedStopping(t),before=f.counters();
 // Minimal context marker simulates the existence check only; context
 // lifecycle and its full schema are covered in the dedicated context suite.
 f.db.exec('CREATE TABLE core_model_context_grants(operation_key TEXT PRIMARY KEY)');
 f.db.prepare('INSERT INTO core_model_context_grants VALUES(?)').run(f.claim().operation_key);
 const b=bridgeFixture(f),r=await b.bridge.inspectStoppingProvider(session,f.target());
 assert.equal(r.status,'await_cancellation_evidence');assert.equal(r.budget,'held');assert.equal(b.calls(),0);assert.deepEqual(f.counters(),before);f.check();
});

async function d1RecoveryFixture(t){
 const f=await acceptedStopping(t);f.db.exec(readFileSync(new URL('../evaluation/core-model-context.sql',import.meta.url),'utf8'));
 let reads=0;
 const adapter={prepare(sql){reads++;assert.match(sql,/^SELECT /);return {bind(...args){return {all:async()=>({success:true,results:f.db.prepare(sql).all(...args)})};}};}};
 const options={expectedRevision:f.state().revision,usageSalt:'fixture',projectRef:'proj_fixture'};
 return {...f,reads:()=>reads,options,read:(s=scope,o=options)=>readD1RecoverySnapshot(adapter,s,o)};
}
test('D1 recovery preflight reads exact real reservation and accepted stopping snapshot in one query',async t=>{
 const f=await d1RecoveryFixture(t),before=f.counters(),d=f.db.prepare('SELECT * FROM core_local_openai_dispatches').get();
 const r=await f.read();assert.ok(r);assert.equal(f.reads(),1);assert.equal(r.authorization,'not_granted');assert.equal(r.revision,f.state().revision);assert.equal(r.operationKey,d.operation_key);assert.equal(r.expectedDispatch.responseId,d.response_id);assert.equal(r.expectedDispatch.correlation,d.correlation);assert.match(r.snapshotDigest,/^[a-f0-9]{64}$/);assert.ok(Object.isFrozen(r.expectedDispatch));assert.deepEqual(await f.read(),r);assert.deepEqual(f.counters(),before);f.check();
});
test('D1 recovery preflight rejects other owner, workspace, task, revision, project and salt',async t=>{
 const f=await d1RecoveryFixture(t);
 for(const s of [{...scope,userId:'u2'},{...scope,workspaceId:'w2'},{...scope,taskId:'t2'}])assert.equal(await f.read(s),null);
 for(const o of [{...f.options,expectedRevision:3},{...f.options,projectRef:'proj_other'},{...f.options,usageSalt:'wrong'}])assert.equal(await f.read(scope,o),null);
 const n=f.reads();assert.equal(await f.read({...scope,userId:"u1' OR 1=1"}),null);assert.equal(f.reads(),n);f.check();
});
test('D1 recovery preflight fails closed for missing context schema',async t=>{
 const f=await acceptedStopping(t);const adapter={prepare:sql=>({bind:(...args)=>({all:async()=>({success:true,results:f.db.prepare(sql).all(...args)})})})};
 assert.equal(await readD1RecoverySnapshot(adapter,scope,{expectedRevision:f.state().revision,usageSalt:'fixture',projectRef:'proj_fixture'}),null);f.check();
});
for(const [label,sql] of [
 ['unaccepted dispatch',"UPDATE core_local_openai_dispatches SET response_id=NULL"],
 ['invalid binding',"UPDATE core_local_openai_dispatches SET binding_digest=replace(binding_digest,substr(binding_digest,1,1),'z')"],
 ['missing hold',"UPDATE daily_usage SET units=0"],
 ['invalid journal',"UPDATE core_task_events SET event_json='{}' WHERE revision=1"],
 ['existing completion',"INSERT INTO core_task_budget_completions SELECT operation_key,run_id,4,'uncertain',correlation FROM core_local_openai_dispatches"],
 ['existing settlement',"INSERT INTO core_task_budget_settlements SELECT operation_key,correlation,1,binding_digest FROM core_local_openai_dispatches"],
 ['existing release',"INSERT INTO core_task_budget_cancellation_releases SELECT operation_key,4,correlation FROM core_local_openai_dispatches"],
 ['context grant',"INSERT INTO core_model_context_grants(grant_id,user_id,workspace_id,task_id,operation_key,binding_json,binding_digest,issued_at,expires_at) SELECT 'g1',user_id,workspace_id,task_id,operation_key,'{}',binding_digest,1,2 FROM core_task_budget_reservations"]
])test('D1 recovery preflight rejects '+label,async t=>{const f=await d1RecoveryFixture(t);f.db.exec(sql);assert.equal(await f.read(),null);assert.equal(f.reads(),1);});
test('D1 recovery fingerprint detects same-revision event and counter changes',async t=>{
 const f=await d1RecoveryFixture(t),a=await f.read();assert.ok(a);f.db.exec("UPDATE core_task_events SET event_id='changed' WHERE revision=1");const b=await f.read();assert.ok(b);assert.notEqual(a.snapshotDigest,b.snapshotDigest);f.db.exec("UPDATE daily_usage SET units=units+1 WHERE subject NOT LIKE '%:receipt:%'");const c=await f.read();assert.ok(c);assert.notEqual(b.snapshotDigest,c.snapshotDigest);f.check();
});
