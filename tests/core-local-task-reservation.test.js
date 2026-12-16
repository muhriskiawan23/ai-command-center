import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createLocalTaskReservation} from '../evaluation/core-local-task-reservation.js';
import {createLocalAdmissionAudit,createLocalReservedStart} from '../evaluation/core-local-admission-audit.js';
import {createLocalTaskCompletion} from '../evaluation/core-local-task-completion.js';
import {createLocalBudgetRecovery} from '../evaluation/core-local-budget-recovery.js';
import {createLocalTaskSettlement} from '../evaluation/core-local-task-settlement.js';
import {createLocalOpenAIDispatchReceipts} from '../evaluation/core-local-openai-dispatch.js';
import {createOpenAIResponseEvidence} from '../evaluation/core-openai-response-evidence.js';
import {createConfiguredTaskModelInspector} from '../src/core/task-model-config.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'};
const target={workspaceId:'w1',taskId:'t1',stepId:'s1',requestId:'r1',expectedRevision:0};
const counter='provider:openai:backup:text:global:micro-usd',action='research.synthesize';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'bor-reservation-')),path=join(dir,'journal.db'),handles=[];
 t.after(()=>{for(const db of handles)if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true});});
 const open=()=>{const db=new DatabaseSync(path);handles.push(db);db.exec('PRAGMA foreign_keys=ON');return db;};
 const db=open();db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const name of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql'])db.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u1','w1','r2',1);");
 const journal=createTaskJournal(db);for(const taskId of ['t1','t2'])journal.create({...scope,taskId},{steps:[{id:'s1',capability:'research',action,dependsOn:[]}]});
 const registry=createCoreRegistry([{key:action,permission:action,effect:'read',dataClass:'private',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 const inspector=createConfiguredTaskModelInspector({policies:[{action,profile:'research_synthesis',minQuality:80,allowAlternative:false}]});
 let now=Date.UTC(2026,11,4,23,59),allowed=true,cost=10,reads=0;
 const env={USAGE_SALT:'synthetic-only',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.0001',BOR_LUNA_TEXT_POOL_USER:'0.0001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.00002',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.00004'};
 const config=(extra={},pricing={rateVersion:'fixture-v1',rates:[1000000n,1000000n]})=>({registry,inspector,clock:()=>now,lunaModelId:'fixture-luna',...pricing,budgetEnv:{...env,...extra},readPolicyInputs(s,workload){reads++;assert.equal(s.userId,'u1');assert.equal(workload.action,action);return {channel:'api',deadlineAt:now+1000,maxCostMicroUsd:20,maxSteps:1,allowedPermissions:allowed?[action]:[],remainingMicroUsd:20,candidates:[{id:'fixture-luna',provider:'openai',entitlementVerified:true,policyAllowed:true,available:true,verifiedCapabilities:['text'],qualityCapability:'research_synthesis',quality:90,evidenceExpiresAt:now+1000,allInCostMicroUsd:cost,estimatedLatencyMs:10}]};}});
 const service=(db2=db,extra={},pricing)=>createLocalTaskReservation(db2,config(extra,pricing));
 const audit=(db2=db,extra={},pricing)=>createLocalAdmissionAudit(db2,config(extra,pricing));
 const start=(db2=db,extra={},pricing,dispatchEvidence)=>createLocalReservedStart(db2,{...config(extra,pricing),dispatchEvidence});
 const snapshot=(db2=db)=>db2.prepare('SELECT day,subject,units FROM daily_usage ORDER BY day,subject').all();
 const claims=(db2=db)=>db2.prepare('SELECT * FROM core_task_budget_reservations').all();
 return {db,open,journal,service,audit,start,snapshot,claims,reads:()=>reads,setAllowed:x=>allowed=x,setCost:x=>cost=x,advance:()=>now+=120000};
}
test('atomic local reservation persists binding and existing counters without granting execution',async t=>{
 const f=fixture(t),r=await f.service().reserve(session,target);
 assert.equal(r.status,'reserved');assert.equal(r.authorization,'not_granted');assert.equal(f.claims().length,1);
 const claim=f.claims()[0];assert.equal(claim.operation_key,r.operationKey);assert.equal(claim.reserved_micro_usd,10);assert.equal(f.snapshot().length,4);assert.ok(f.snapshot().every(x=>x.units===10));
 assert.equal(f.journal.read(scope).revision,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.doesNotMatch(JSON.stringify(r),/receipt|fixture-luna|provider:openai/);
});
test('concurrent same-operation requests reserve once; reopen and UTC rollover cannot charge again',async t=>{
 const f=fixture(t),svc=f.service();const result=await Promise.allSettled([svc.reserve(session,target),svc.reserve(session,{...target,requestId:'retry'})]);
 assert.equal(result.filter(x=>x.status==='fulfilled'&&x.value.status==='reserved').length,1);assert.match(result.find(x=>x.status==='rejected').reason.message,/reservation_already_recorded/);
 const before=f.snapshot();f.db.close();const db=f.open();await assert.rejects(f.service(db).reserve(session,target),/reservation_already_recorded/);
 f.advance();await assert.rejects(f.service(db).reserve(session,target),/reservation_conflict/);assert.deepEqual(f.snapshot(db),before);assert.equal(f.claims(db).length,1);
});
test('failed binding insert rolls back every provider counter',async t=>{
 const f=fixture(t);f.db.exec("CREATE TRIGGER reject_binding BEFORE INSERT ON core_task_budget_reservations BEGIN SELECT RAISE(ABORT,'fixture_failure'); END");
 await assert.rejects(f.service().reserve(session,target),/fixture_failure/);assert.deepEqual(f.snapshot(),[]);assert.deepEqual(f.claims(),[]);assert.equal(f.journal.read(scope).revision,0);
 f.db.exec('DROP TRIGGER reject_binding');assert.equal((await f.service().reserve(session,target)).status,'reserved');assert.equal(f.claims().length,1);
});
test('existing provider cap denial adds neither binding nor counter',async t=>{
 const f=fixture(t);f.db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run('2026-12-04',counter,95,1);
 const before=f.snapshot();assert.deepEqual(await f.service().reserve(session,target),{status:'budget_denied',authorization:'not_granted'});assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.claims(),[]);
});
test('stale revision, wrong owner and revoked permission cannot reserve',async t=>{
 const f=fixture(t);await assert.rejects(f.service().reserve({id:'u2'},target),/journal_not_found/);await assert.rejects(f.service().reserve(session,{...target,expectedRevision:1}),/stale_revision/);assert.equal(f.reads(),0);
 f.setAllowed(false);assert.equal((await f.service().reserve(session,target)).reason,'permission_required');assert.deepEqual(f.snapshot(),[]);
 f.setAllowed(true);const p=f.service().reserve(session,target);f.setAllowed(false);await assert.rejects(p,/reservation_intent_changed/);assert.deepEqual(f.snapshot(),[]);assert.deepEqual(f.claims(),[]);
});
test('changed intent or revision during hash preparation cannot charge',async t=>{
 const f=fixture(t);const p=f.service().reserve(session,target);f.setCost(11);await assert.rejects(p,/reservation_intent_changed/);assert.deepEqual(f.snapshot(),[]);
 const q=f.service().reserve(session,target);f.journal.append(scope,'cancel',{taskId:'t1',expectedRevision:0,type:'cancel_requested'});await assert.rejects(q,/stale_revision/);assert.deepEqual(f.claims(),[]);assert.deepEqual(f.snapshot(),[]);
});
test('separate tasks share existing account cap; task deletion does not refund counters',async t=>{
 const f=fixture(t);assert.equal((await f.service().reserve(session,target)).status,'reserved');assert.equal((await f.service().reserve(session,{...target,taskId:'t2'})).status,'reserved');
 const before=f.snapshot();assert.equal(before.find(x=>x.subject===counter).units,20);assert.equal(f.claims().length,2);f.db.exec("DELETE FROM core_tasks WHERE id='t1'");assert.equal(f.claims().length,1);assert.deepEqual(f.snapshot(),before);
});

function recordFinish(f,claim,taskId='t1',outcome='succeeded',admissionRef=claim.operation_key){
 // Seed intentionally invalid historical metadata directly; the hardened
 // journal must no longer be usable to manufacture these negative fixtures.
 const keys=[scope.userId,scope.workspaceId,taskId];
 const events=[{taskId,expectedRevision:0,type:'start',stepId:'s1',runId:'run:'+taskId,admissionRef},
   {taskId,expectedRevision:1,type:'finish',stepId:'s1',runId:'run:'+taskId,receiptRef:'receipt:'+taskId,outcome}];
 f.db.exec('BEGIN IMMEDIATE');
 try{
  for(const [i,event] of events.entries()){
   f.db.prepare('UPDATE core_task_journals SET revision=? WHERE user_id=? AND workspace_id=? AND task_id=?').run(i+1,...keys);
   f.db.prepare('INSERT INTO core_task_events VALUES (?,?,?,?,?,?)').run(...keys,i+1,event.type,JSON.stringify(event));
  }
  f.db.exec('COMMIT');
 }catch(error){f.db.exec('ROLLBACK');throw error;}
}
async function verifiedFinish(f,taskId='t1'){
 f.start().record(session,{...target,taskId});
 await completion(f.db).record(session,{...completionTarget,taskId});
}
const measured=b=>({...b,verified:true,inputBound:10,outputBound:10,response:{id:'fixture-provider-response',model:'fixture-luna',usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}}});
// Historical reservation fixtures have no dispatch row. Opt in explicitly in tests only.
const settlement=(db,verifyUsage=async b=>measured(b),usageSalt='synthetic-only',pricing={rateVersion:'fixture-v1',rates:[1000000n,1000000n]},fixtureOnlyAllowMissingDispatch=true)=>createLocalTaskSettlement(db,{verifyUsage,usageSalt,modelId:'fixture-luna',...pricing,fixtureOnlyAllowMissingDispatch});
const settleTarget={workspaceId:'w1',taskId:'t1'};
const records=db=>db.prepare('SELECT * FROM core_task_budget_settlements').all();
test('verified synthetic measured receipt settles existing counters once across UTC rollover and reopen',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];await verifiedFinish(f);f.advance();
 const r=await settlement(f.db).settle(session,settleTarget);assert.deepEqual(r,{status:'settled',operationKey:claim.operation_key,actualMicroUsd:3,authorization:'not_granted'});
 assert.equal(records(f.db).length,1);assert.equal(records(f.db)[0].actual_micro_usd,3);assert.ok(f.snapshot().every(x=>x.day===claim.day&&x.units===(x.subject===claim.receipt_marker?0:3)));
 const before=f.snapshot();f.db.close();const db=f.open();await assert.rejects(settlement(db).settle(session,settleTarget),/already_settled/);assert.deepEqual(f.snapshot(db),before);assert.equal(createTaskJournal(db).read(scope).revision,2);
});
test('unverified, mismatched, incomplete and over-bound usage retain entire reservation',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();
 for(const modify of [b=>({...measured(b),verified:false}),b=>({...measured(b),runId:'wrong'}),b=>({...measured(b),bindingDigest:'wrong'}),b=>({...measured(b),receiptRef:'wrong'}),b=>({...measured(b),inputBound:1}),b=>({...measured(b),response:{...measured(b).response,model:'wrong'}}),b=>({...measured(b),response:{...measured(b).response,usage:{prompt_tokens:10,completion_tokens:1,total_tokens:11}}})]){
  await assert.rejects(settlement(f.db,async b=>modify(b)).settle(session,settleTarget),/usage_(unverified|outside_reservation)/);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
 }
});
test('pending, wrong admission and uncertain journal cannot reach trusted usage verification',async t=>{
 for(const kind of ['pending','wrong','uncertain']){
  const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];if(kind!=='pending')recordFinish(f,claim,'t1',kind==='uncertain'?'uncertain':'succeeded',kind==='wrong'?'wrong':claim.operation_key);
  const before=f.snapshot();let calls=0;const svc=settlement(f.db,async b=>{calls++;return measured(b);});await assert.rejects(svc.settle(session,settleTarget),/settlement_evidence_unavailable/);assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);
 }
});
test('duplicate measured provider response across tasks rolls back second settlement',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await f.service().reserve(session,{...target,taskId:'t2'});
 for(const claim of f.claims())await verifiedFinish(f,claim.task_id);await settlement(f.db).settle(session,settleTarget);const before=f.snapshot();
 await assert.rejects(settlement(f.db).settle(session,{...settleTarget,taskId:'t2'}),/UNIQUE constraint failed/);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,1);
});
test('settlement metadata insertion failure rolls back counters and marker',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();f.db.exec("CREATE TRIGGER reject_settlement BEFORE INSERT ON core_task_budget_settlements BEGIN SELECT RAISE(ABORT,'settlement_failure'); END");
 await assert.rejects(settlement(f.db).settle(session,settleTarget),/settlement_failure/);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);f.db.exec('DROP TRIGGER reject_settlement');assert.equal((await settlement(f.db).settle(session,settleTarget)).status,'settled');
});
test('wrong scope, salt change and concurrent attempts cannot release extra capacity',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();await assert.rejects(settlement(f.db).settle({id:'u2'},settleTarget),/journal_not_found/);await assert.rejects(settlement(f.db,undefined,'wrong-salt').settle(session,settleTarget),/settlement_unavailable/);assert.deepEqual(f.snapshot(),before);
 const svc=settlement(f.db),results=await Promise.allSettled([svc.settle(session,settleTarget),svc.settle(session,settleTarget)]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(records(f.db).length,1);assert.equal(f.snapshot().find(x=>x.subject===counter).units,3);
});

test('stored rate version and exact rates bind reservation and settlement before verifier',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];assert.equal(claim.rate_version,'fixture-v1');assert.match(claim.pricing_digest,/^[a-f0-9]{64}$/);
 const before=f.snapshot();
 for(const pricing of [{rateVersion:'fixture-v2',rates:[1000000n,1000000n]},{rateVersion:'fixture-v1',rates:[500000n,1000000n]}])await assert.rejects(f.service(f.db,{},pricing).reserve(session,target),/reservation_conflict/);
 await verifiedFinish(f);let calls=0;
 for(const pricing of [{rateVersion:'fixture-v2',rates:[1000000n,1000000n]},{rateVersion:'fixture-v1',rates:[500000n,1000000n]}])await assert.rejects(settlement(f.db,async b=>{calls++;return measured(b);},'synthetic-only',pricing).settle(session,settleTarget),/pricing_binding_mismatch/);
 assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.equal((await settlement(f.db).settle(session,settleTarget)).actualMicroUsd,3);
});
test('trusted pricing is snapshotted and evidence must match the stored pricing digest',async t=>{
 const f=fixture(t),rates=[1000000n,1000000n],svc=f.service(f.db,{},{rateVersion:'fixture-v1',rates});rates[0]=1n;
 await svc.reserve(session,target);await verifiedFinish(f);const before=f.snapshot();
 for(const extra of [{rateVersion:'wrong'},{pricingDigest:'wrong'}])await assert.rejects(settlement(f.db,async b=>({...measured(b),...extra})).settle(session,settleTarget),/usage_unverified/);
 assert.deepEqual(f.snapshot(),before);const settlementRates=[1000000n,1000000n];const settler=settlement(f.db,undefined,'synthetic-only',{rateVersion:'fixture-v1',rates:settlementRates});settlementRates[0]=1n;assert.equal((await settler.settle(session,settleTarget)).actualMicroUsd,3);
});
test('deleted task cannot make a previously settled provider response reusable',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await f.service().reserve(session,{...target,taskId:'t2'});for(const claim of f.claims())await verifiedFinish(f,claim.task_id);
 await settlement(f.db).settle(session,settleTarget);f.db.exec("DELETE FROM core_tasks WHERE id='t1'");assert.equal(records(f.db).length,0);
 const guards=f.db.prepare('SELECT * FROM core_task_budget_response_guard').all();assert.equal(guards.length,1);assert.deepEqual(Object.keys(guards[0]),['provider_request_digest','reservation_day']);
 const before=f.snapshot();await assert.rejects(settlement(f.db).settle(session,{...settleTarget,taskId:'t2'}),/UNIQUE constraint failed/);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('replay guard and settlement metadata roll back together on a failed settlement insert',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();f.db.exec("CREATE TRIGGER reject_settlement BEFORE INSERT ON core_task_budget_settlements BEGIN SELECT RAISE(ABORT,'settlement_failure'); END");
 await assert.rejects(settlement(f.db).settle(session,settleTarget),/settlement_failure/);assert.deepEqual(f.snapshot(),before);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_budget_response_guard').get().n,0);f.db.exec('DROP TRIGGER reject_settlement');assert.equal((await settlement(f.db).settle(session,settleTarget)).status,'settled');
});

test('admission audit is read-only, scoped and never grants dispatch',async t=>{
 const f=fixture(t);assert.equal(f.audit().inspect(session,target).reason,'reservation_required');
 await f.service().reserve(session,target);const before=f.snapshot(),claims=f.claims();
 const r=f.audit().inspect(session,target);assert.deepEqual(r,{status:'review_required',reason:'reservation_consistent',taskId:'t1',stepId:'s1',expectedRevision:0,authorization:'not_granted'});
 assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.claims(),claims);assert.equal(f.journal.read(scope).revision,0);
 assert.throws(()=>f.audit().inspect({id:'u2'},target),/journal_not_found/);
 f.db.close();const db=f.open();assert.deepEqual(f.audit(db).inspect(session,target),r);
});
test('admission audit rechecks permission, quote, tariff and day without charging',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const before=f.snapshot();
 f.setAllowed(false);assert.equal(f.audit().inspect(session,target).reason,'permission_required');f.setAllowed(true);
 f.setCost(11);assert.equal(f.audit().inspect(session,target).reason,'reservation_binding_mismatch');f.setCost(10);
 assert.equal(f.audit(f.db,{}, {rateVersion:'fixture-v2',rates:[1000000n,1000000n]}).inspect(session,target).reason,'reservation_binding_mismatch');
 f.advance();assert.equal(f.audit().inspect(session,target).reason,'reservation_binding_mismatch');assert.deepEqual(f.snapshot(),before);
});
test('admission audit blocks altered marker, consumed marker and missing or invalid counters',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];
 f.db.prepare('UPDATE core_task_budget_reservations SET receipt_marker=?').run(claim.receipt_marker+'x');assert.equal(f.audit().inspect(session,target).reason,'receipt_binding_mismatch');
 f.db.prepare('UPDATE core_task_budget_reservations SET receipt_marker=?').run(claim.receipt_marker);
 const mutate=(key,units)=>f.db.prepare('UPDATE daily_usage SET units=? WHERE subject=?').run(units,key);
 mutate(claim.receipt_marker,0);assert.equal(f.audit().inspect(session,target).reason,'budget_counter_mismatch');mutate(claim.receipt_marker,10);
 for(const invalid of [-1,9,10.5,'bad',9007199254740992]){mutate(counter,invalid);assert.equal(f.audit().inspect(session,target).reason,'budget_counter_mismatch');}mutate(counter,10);
 f.db.prepare('DELETE FROM daily_usage WHERE subject=?').run(counter);assert.equal(f.audit().inspect(session,target).reason,'budget_counter_mismatch');
});
test('admission audit respects changed caps and rejects a task that has started',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);
 f.db.prepare('UPDATE daily_usage SET units=41 WHERE subject LIKE ?').run(counter+':pool:user:account:%');assert.equal(f.audit().inspect(session,target).reason,'budget_counter_mismatch');
 recordFinish(f,f.claims()[0]);assert.throws(()=>f.audit().inspect(session,target),/stale_revision/);
 assert.equal(f.audit().inspect(session,{...target,expectedRevision:2}).reason,'stopped');
});

test('reserved start records exactly one journal event with no new charge or dispatch permission',async t=>{
 const f=fixture(t);assert.throws(()=>f.start().record(session,target),/reserved_start_blocked:reservation_required/);
 await f.service().reserve(session,target);const claim=f.claims()[0],before=f.snapshot();
 const r=f.start().record(session,{...target,admissionRef:'untrusted',runId:'untrusted'});assert.deepEqual(r,{status:'start_recorded',taskId:'t1',revision:1,authorization:'not_granted'});
 const state=f.journal.read(scope);assert.equal(state.status,'running');assert.equal(state.steps[0].admissionRef,claim.operation_key);assert.notEqual(state.steps[0].runId,'untrusted');assert.deepEqual(f.snapshot(),before);
 assert.throws(()=>f.start().record(session,target),/stale_revision/);f.db.close();const db=f.open();assert.throws(()=>f.start(db).record(session,{...target,expectedRevision:1}),/reserved_start_not_admitted|reserved_start_blocked:wait_for_running|task_run_in_progress/);assert.equal(createTaskJournal(db).read(scope).revision,1);
});
test('reserved start denies stale policy, changed quote, wrong owner and invalid counters',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const before=f.snapshot();
 assert.throws(()=>f.start().record({id:'u2'},target),/journal_not_found/);
 f.setAllowed(false);assert.throws(()=>f.start().record(session,target),/reserved_start_blocked:permission_required/);f.setAllowed(true);
 f.setCost(11);assert.throws(()=>f.start().record(session,target),/reserved_start_blocked:reservation_binding_mismatch/);f.setCost(10);assert.deepEqual(f.snapshot(),before);
 f.db.prepare('UPDATE daily_usage SET units=0 WHERE subject=?').run(f.claims()[0].receipt_marker);const changed=f.snapshot();assert.throws(()=>f.start().record(session,target),/reserved_start_blocked:budget_counter_mismatch/);assert.deepEqual(f.snapshot(),changed);assert.equal(f.journal.read(scope).revision,0);
});
test('failed start event insert rolls back journal revision and retains reservation',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const before=f.snapshot();
 f.db.exec("CREATE TRIGGER reject_start BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'start_failure'); END");
 assert.throws(()=>f.start().record(session,target),/start_failure/);assert.equal(f.journal.read(scope).revision,0);assert.deepEqual(f.snapshot(),before);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_outbox').get().n,0);
 f.db.exec('DROP TRIGGER reject_start');assert.equal(f.start().record(session,target).revision,1);
});
test('guarded start can feed synthetic measured settlement without caller-supplied admission',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);
 await completion(f.db).record(session,completionTarget);
 assert.equal((await settlement(f.db).settle(session,settleTarget)).actualMicroUsd,3);assert.equal(f.journal.read(scope).revision,2);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('guard is required and separate connections cannot record a second start',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];
 assert.throws(()=>f.journal.appendReservedStart(scope,'unguarded',{taskId:'t1',expectedRevision:0,type:'start',stepId:'s1',runId:'bad-run',admissionRef:claim.operation_key}),/reserved_start_not_admitted/);
 const db=f.open();const before=f.snapshot();assert.equal(f.start(db).record(session,target).revision,1);
 assert.throws(()=>f.start().record(session,target),/stale_revision/);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,1);assert.deepEqual(f.snapshot(),before);
});
test('cancelled reserved task cannot record a start or automatically release its budget',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const before=f.snapshot();f.journal.append(scope,'cancel',{taskId:'t1',expectedRevision:0,type:'cancel_requested'});
 assert.throws(()=>f.start().record(session,target),/stale_revision/);assert.throws(()=>f.start().record(session,{...target,expectedRevision:1}),/reserved_start_blocked:stopped/);
 assert.equal(f.journal.read(scope).status,'cancelled');assert.deepEqual(f.snapshot(),before);assert.equal(f.db.prepare('SELECT count(*) AS n FROM core_task_events').get().n,1);
});

const completionTarget={workspaceId:'w1',taskId:'t1',expectedRevision:1};
const verifiedOutcome=b=>({...b,verified:true,outcome:'succeeded',evidenceRef:'fixture-execution-evidence'});
const completion=(db,verifyOutcome=async b=>verifiedOutcome(b))=>createLocalTaskCompletion(db,{verifyOutcome});
const completionRows=db=>db.prepare('SELECT * FROM core_task_budget_completions').all();
test('guarded completion binds exact run and records metadata atomically without changing costs',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot(),running=f.journal.read(scope);
 const r=await completion(f.db).record(session,{...completionTarget,runId:'untrusted',outcome:'failed'});
 assert.deepEqual(r,{status:'succeeded',revision:2,authorization:'not_granted'});const row=completionRows(f.db)[0];assert.equal(row.run_id,running.steps[0].runId);assert.equal(row.operation_key,f.claims()[0].operation_key);assert.equal(row.finish_revision,2);assert.equal(f.journal.read(scope).steps[0].receiptRef,'completion:'+row.evidence_digest);assert.deepEqual(f.snapshot(),before);
 assert.equal((await settlement(f.db).settle(session,settleTarget)).actualMicroUsd,3);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('unverified or mismatched outcomes cannot finish or release a reservation',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();
 for(const extra of [{verified:false},{runId:'wrong'},{bindingDigest:'wrong'},{pricingDigest:'wrong'},{expectedRevision:2},{modelId:'wrong'},{outcome:'failed'},{evidenceRef:'bad ref'}])await assert.rejects(completion(f.db,async b=>({...verifiedOutcome(b),...extra})).record(session,completionTarget),/completion_evidence_unverified/);
 assert.equal(f.journal.read(scope).revision,1);assert.deepEqual(completionRows(f.db),[]);assert.deepEqual(f.snapshot(),before);
});
test('verified uncertain outcome remains reconciliation_required after reopen and retains budget',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();assert.equal((await completion(f.db,async b=>({...verifiedOutcome(b),outcome:'uncertain'})).record(session,completionTarget)).status,'reconciliation_required');
 f.db.close();const db=f.open();assert.equal(createTaskJournal(db).read(scope).status,'reconciliation_required');assert.equal(completionRows(db)[0].outcome,'uncertain');await assert.rejects(settlement(db).settle(session,settleTarget),/settlement_evidence_unavailable/);assert.deepEqual(f.snapshot(db),before);
});
test('cancellation during async verification makes completion stale, retains reservation',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();
 await assert.rejects(completion(f.db,async b=>{f.journal.append(scope,'cancel-during-proof',{taskId:'t1',expectedRevision:1,type:'cancel_requested'});return verifiedOutcome(b);}).record(session,completionTarget),/stale_revision/);
 assert.equal(f.journal.read(scope).status,'stopping');assert.deepEqual(completionRows(f.db),[]);assert.deepEqual(f.snapshot(),before);
});
test('completion and journal event rollback together after event insertion failure',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();f.db.exec("CREATE TRIGGER reject_finish BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'finish_failure'); END");
 await assert.rejects(completion(f.db).record(session,completionTarget),/finish_failure/);assert.deepEqual(completionRows(f.db),[]);assert.equal(f.journal.read(scope).revision,1);assert.deepEqual(f.snapshot(),before);f.db.exec('DROP TRIGGER reject_finish');assert.equal((await completion(f.db).record(session,completionTarget)).revision,2);
});
test('wrong owner, missing guard and simultaneous completion attempts cannot add a second finish',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const run=f.journal.read(scope).steps[0].runId,before=f.snapshot();
 await assert.rejects(completion(f.db).record({id:'u2'},completionTarget),/journal_not_found/);assert.throws(()=>f.journal.appendReservedFinish(scope,'unguarded-finish',{taskId:'t1',expectedRevision:1,type:'finish',stepId:'s1',runId:run,receiptRef:'unverified',outcome:'succeeded'}),/reserved_finish_not_verified/);
 const db=f.open();const results=await Promise.allSettled([completion(f.db).record(session,completionTarget),completion(db).record(session,completionTarget)]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(completionRows(db).length,1);assert.equal(f.journal.read(scope).revision,2);assert.deepEqual(f.snapshot(),before);
});

test('raw journal success without completion provenance never reaches usage verifier',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);recordFinish(f,f.claims()[0]);const before=f.snapshot();let calls=0;
 await assert.rejects(settlement(f.db,async b=>{calls++;return measured(b);}).settle(session,settleTarget),/completion_provenance_required/);
 assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.deepEqual(records(f.db),[]);
});
test('missing or inconsistent completion metadata retains reservation',async t=>{
 for(const sql of ["DELETE FROM core_task_budget_completions","UPDATE core_task_budget_completions SET run_id='wrong'","UPDATE core_task_budget_completions SET finish_revision=3","UPDATE core_task_budget_completions SET outcome='uncertain'","UPDATE core_task_budget_completions SET evidence_digest='"+'a'.repeat(64)+"'"]){
  const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();f.db.exec(sql);let calls=0;
  await assert.rejects(settlement(f.db,async b=>{calls++;return measured(b);}).settle(session,settleTarget),/completion_provenance_required/);assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.deepEqual(records(f.db),[]);
 }
});
test('usage verifier must bind completion digest and completion cannot change during verification',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);const before=f.snapshot();
 await assert.rejects(settlement(f.db,async b=>({...measured(b),completionDigest:'wrong'})).settle(session,settleTarget),/usage_unverified/);
 await assert.rejects(settlement(f.db,async b=>{f.db.exec('DELETE FROM core_task_budget_completions');return measured(b);}).settle(session,settleTarget),/completion_provenance_required|settlement_binding_changed/);
 assert.deepEqual(f.snapshot(),before);assert.deepEqual(records(f.db),[]);
});

test('stopping recovery records only verified uncertainty after reopen, retaining all charges',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();
 f.journal.append(scope,'cancel-running',{taskId:'t1',expectedRevision:1,type:'cancel_requested'});
 f.db.close();const db=f.open(),stopped={...completionTarget,expectedRevision:2};
 await assert.rejects(completion(db).record(session,stopped),/completion_not_ready/);
 const r=await completion(db,async b=>{assert.equal(b.stopping,true);assert.equal(b.expectedRevision,2);return {...verifiedOutcome(b),outcome:'uncertain'};}).recordStopping(session,stopped);
 assert.deepEqual(r,{status:'reconciliation_required',revision:3,authorization:'not_granted'});
 assert.equal(completionRows(db)[0].finish_revision,3);assert.equal(completionRows(db)[0].outcome,'uncertain');assert.deepEqual(f.snapshot(db),before);
 await assert.rejects(settlement(db).settle(session,settleTarget),/settlement_evidence_unavailable/);assert.deepEqual(f.snapshot(db),before);
});
test('stopping path denies definitive success or cancelled claims and stale or foreign proof',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);const before=f.snapshot();let calls=0;
 await assert.rejects(completion(f.db,async b=>{calls++;return verifiedOutcome(b);}).recordStopping(session,completionTarget),/completion_not_ready/);assert.equal(calls,0);
 f.journal.append(scope,'cancel-running',{taskId:'t1',expectedRevision:1,type:'cancel_requested'});const stopped={...completionTarget,expectedRevision:2};
 for(const extra of [{outcome:'succeeded'},{outcome:'cancelled'},{stopping:false},{expectedRevision:1},{runId:'wrong'},{verified:false}])await assert.rejects(completion(f.db,async b=>({...verifiedOutcome(b),outcome:'uncertain',...extra})).recordStopping(session,stopped),/completion_evidence_unverified/);
 await assert.rejects(completion(f.db).recordStopping({id:'u2'},stopped),/journal_not_found/);assert.equal(f.journal.read(scope).status,'stopping');assert.deepEqual(completionRows(f.db),[]);assert.deepEqual(f.snapshot(),before);
});
test('stopping recovery cannot overwrite a competing finish or commit after insertion failure',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);f.start().record(session,target);f.journal.append(scope,'cancel-running',{taskId:'t1',expectedRevision:1,type:'cancel_requested'});const stopped={...completionTarget,expectedRevision:2},before=f.snapshot();
 const verify=async b=>({...verifiedOutcome(b),outcome:'uncertain'});
 f.db.exec("CREATE TRIGGER reject_recovery BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'recovery_failure'); END");
 await assert.rejects(completion(f.db,verify).recordStopping(session,stopped),/recovery_failure/);assert.deepEqual(completionRows(f.db),[]);assert.equal(f.journal.read(scope).revision,2);assert.deepEqual(f.snapshot(),before);f.db.exec('DROP TRIGGER reject_recovery');
 const db=f.open();const outcomes=await Promise.allSettled([completion(f.db,verify).recordStopping(session,stopped),completion(db,verify).recordStopping(session,stopped)]);assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(completionRows(db).length,1);assert.equal(f.journal.read(scope).revision,3);assert.deepEqual(f.snapshot(),before);
});

const diagnose=(db,expectedRevision,taskId='t1')=>createLocalBudgetRecovery(db,{usageSalt:'synthetic-only'}).inspect(session,{workspaceId:'w1',taskId,expectedRevision});
test('budget recovery follows reserved, running, completed and settled snapshots without writing',async t=>{
 const f=fixture(t);assert.equal(diagnose(f.db,0).status,'no_reservation_recorded');await f.service().reserve(session,target);
 assert.equal(diagnose(f.db,0).status,'await_admission_review');f.start().record(session,target);assert.equal(diagnose(f.db,1).status,'await_execution_evidence');
 await completion(f.db).record(session,completionTarget);assert.equal(diagnose(f.db,2).status,'await_usage_verification');await settlement(f.db).settle(session,settleTarget);
 const before=f.snapshot();f.db.close();const db=f.open();assert.deepEqual(diagnose(db,2),{taskId:'t1',revision:2,status:'settlement_recorded',budget:'settled',authorization:'not_granted'});assert.deepEqual(f.snapshot(db),before);
});
test('recovery distinguishes pre-start cancellation, stopping and uncertain outcomes without refunds',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await f.service().reserve(session,{...target,taskId:'t2'});f.journal.append(scope,'cancel',{taskId:'t1',expectedRevision:0,type:'cancel_requested'});
 assert.equal(diagnose(f.db,1).status,'cancelled_reservation_review');f.start().record(session,{...target,taskId:'t2'});f.journal.append({...scope,taskId:'t2'},'cancel',{taskId:'t2',expectedRevision:1,type:'cancel_requested'});
 assert.equal(diagnose(f.db,2,'t2').status,'await_cancellation_evidence');await completion(f.db,async b=>({...verifiedOutcome(b),outcome:'uncertain'})).recordStopping(session,{...completionTarget,taskId:'t2',expectedRevision:2});
 const before=f.snapshot();assert.equal(diagnose(f.db,3,'t2').budget,'held');assert.equal(diagnose(f.db,3,'t2').status,'reconciliation_required');assert.deepEqual(f.snapshot(),before);
});
test('recovery fails closed for missing marker, raw success and missing replay guard',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const claim=f.claims()[0];f.db.prepare('UPDATE daily_usage SET units=0 WHERE subject=?').run(claim.receipt_marker);assert.equal(diagnose(f.db,0).budget,'unverified');f.db.prepare('UPDATE daily_usage SET units=10 WHERE subject=?').run(claim.receipt_marker);
 recordFinish(f,claim);assert.equal(diagnose(f.db,2).budget,'unverified');await f.service().reserve(session,{...target,taskId:'t2'});await verifiedFinish(f,'t2');await settlement(f.db).settle(session,{...settleTarget,taskId:'t2'});f.db.exec('DELETE FROM core_task_budget_response_guard');assert.equal(diagnose(f.db,2,'t2').budget,'unverified');
});
test('recovery checks owner and exact revision and does not expose internal proof',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);const svc=createLocalBudgetRecovery(f.db,{usageSalt:'synthetic-only'});assert.throws(()=>svc.inspect({id:'u2'},{...target}),/journal_not_found/);assert.throws(()=>diagnose(f.db,1),/stale_revision/);assert.doesNotMatch(JSON.stringify(diagnose(f.db,0)),/receipt|fixture-luna|provider:openai|operationKey/);
});

const cancelledTarget = {workspaceId: 'w1', taskId: 't1', expectedRevision: 1};
const recovery = db => createLocalBudgetRecovery(db, {usageSalt: 'synthetic-only'});
const releaseRows = db => db.prepare('SELECT * FROM core_task_budget_cancellation_releases').all();

async function reserveAndCancel(f) {
  await f.service().reserve(session, target);
  f.journal.append(scope, 'cancel', {taskId: 't1', expectedRevision: 0, type: 'cancel_requested'});
}

test('pre-start release returns only its own reservation on the original day and replays after reopen', async t => {
  const f = fixture(t);
  await reserveAndCancel(f);
  await f.service().reserve(session, {...target, taskId: 't2'});
  const [first] = f.claims();
  f.advance();
  const secondConnection = f.open();
  const expected = {
    taskId: 't1', revision: 1, status: 'cancelled_reservation_released', budget: 'released', authorization: 'not_granted'
  };
  assert.deepEqual(recovery(secondConnection).releaseCancelled(session, cancelledTarget), expected);
  const after = f.snapshot();
  assert.ok(after.every(row => row.day === first.day && row.units === (row.subject === first.receipt_marker ? 0 : 10)));
  assert.equal(releaseRows(f.db).length, 1);
  assert.equal(records(f.db).length, 0);
  assert.deepEqual(diagnose(f.db, 1), expected);
  f.db.close();
  const reopened = f.open();
  assert.deepEqual(recovery(reopened).releaseCancelled(session, cancelledTarget), expected);
  assert.deepEqual(f.snapshot(reopened), after);
  assert.equal(releaseRows(reopened).length, 1);
  assert.equal(createTaskJournal(reopened).read(scope).revision, 1);
  assert.throws(() => f.start(reopened).record(session, {...target, expectedRevision: 1}), /step_not_ready|reserved_start_blocked/);
});

test('release cannot use a pending, started, stopping or uncertain journal as proof of no start', async t => {
  const f = fixture(t);
  await f.service().reserve(session, target);
  const check = (revision) => {
    const before = f.snapshot();
    assert.throws(() => recovery(f.db).releaseCancelled(session, {...cancelledTarget, expectedRevision: revision}),
      /cancellation_release_unavailable/);
    assert.deepEqual(f.snapshot(), before);
    assert.deepEqual(releaseRows(f.db), []);
  };
  check(0);
  f.start().record(session, target);
  check(1);
  f.journal.append(scope, 'cancel', {taskId: 't1', expectedRevision: 1, type: 'cancel_requested'});
  check(2);
  await completion(f.db, async binding => ({...verifiedOutcome(binding), outcome: 'uncertain'}))
    .recordStopping(session, {...completionTarget, expectedRevision: 2});
  check(3);
});

test('release rejects wrong scope, stale revision and a mismatching marker or counter', async t => {
  const f = fixture(t);
  await reserveAndCancel(f);
  const svc = recovery(f.db);
  assert.throws(() => svc.releaseCancelled({id: 'u2'}, cancelledTarget), /journal_not_found/);
  assert.throws(() => svc.releaseCancelled(session, {...cancelledTarget, expectedRevision: 0}), /stale_revision/);
  const [claim] = f.claims();
  const setUnits = f.db.prepare('UPDATE daily_usage SET units=? WHERE day=? AND subject=?');
  for (const key of [counter, claim.receipt_marker]) {
    setUnits.run(9, claim.day, key);
    const before = f.snapshot();
    assert.throws(() => svc.releaseCancelled(session, cancelledTarget), /cancellation_release_unavailable/);
    assert.deepEqual(f.snapshot(), before);
    assert.deepEqual(releaseRows(f.db), []);
    setUnits.run(10, claim.day, key);
  }
});

test('release record failure rolls back the marker and every counter', async t => {
  const f = fixture(t);
  await reserveAndCancel(f);
  const before = f.snapshot();
  f.db.exec(`CREATE TRIGGER reject_cancellation_release BEFORE INSERT ON core_task_budget_cancellation_releases
    BEGIN SELECT RAISE(ABORT, 'fixture_release_failed'); END`);
  assert.throws(() => recovery(f.open()).releaseCancelled(session, cancelledTarget), /fixture_release_failed/);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(releaseRows(f.db), []);
  assert.equal(diagnose(f.db, 1).budget, 'held');
  f.db.exec('DROP TRIGGER reject_cancellation_release');
  assert.equal(recovery(f.db).releaseCancelled(session, cancelledTarget).budget, 'released');
  f.db.exec("UPDATE core_task_budget_cancellation_releases SET evidence_digest=printf('%064d',0)");
  assert.equal(diagnose(f.db, 1).budget, 'unverified');
  assert.throws(() => recovery(f.db).releaseCancelled(session, cancelledTarget), /cancellation_release_unavailable/);
});

test('an older SQLite fixture keeps read-only diagnosis until the additive release schema is applied', async t => {
  const f = fixture(t);
  await reserveAndCancel(f);
  f.db.exec('DROP TABLE core_task_budget_cancellation_releases');
  const before = f.snapshot();
  assert.equal(diagnose(f.db, 1).budget, 'held');
  assert.throws(() => recovery(f.db).releaseCancelled(session, cancelledTarget), /recovery_release_schema_required/);
  assert.deepEqual(f.snapshot(), before);
  const schema = readFileSync(new URL('../evaluation/core-task-budget-reservation.sql', import.meta.url), 'utf8');
  f.db.exec(schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS core_task_budget_cancellation_releases')));
  assert.equal(recovery(f.db).releaseCancelled(session, cancelledTarget).budget, 'released');
});

const evidenceConfig = {projectRef: 'proj_fixture', inputBound: 7, outputBound: 3};
const dispatchReceipts = db => createLocalOpenAIDispatchReceipts(db, evidenceConfig);
const dispatchRows = db => db.prepare('SELECT * FROM core_local_openai_dispatches').all();

async function recordDispatchIntent(f, task = target) {
  await f.service().reserve(session, task);
  const started = f.start(f.db, {}, undefined, evidenceConfig).record(session, task);
  const keys = {...scope, taskId: task.taskId};
  const claim = f.claims().find(row => row.task_id === task.taskId);
  const step = f.journal.read(keys).steps[0];
  return {
    binding: {scope: keys, stepId: step.id, runId: step.runId, operationKey: claim.operation_key,
      bindingDigest: claim.binding_digest, pricingDigest: claim.pricing_digest, modelId: claim.model_id},
    target: {workspaceId: task.workspaceId, taskId: task.taskId, runId: step.runId, operationKey: claim.operation_key},
    response: {projectRef: evidenceConfig.projectRef, id: 'resp_fixture_' + task.taskId, object: 'response',
      model: claim.model_id, correlation: started.dispatchCorrelation}
  };
}

test('unknown provider acceptance survives a restart and replay cannot submit another task', async t => {
  const f = fixture(t);
  const intent = await recordDispatchIntent(f);
  const before = f.snapshot();
  assert.match(intent.response.correlation, /^[a-f0-9]{64}$/);
  f.db.close();

  const db = f.open(), receipts = dispatchReceipts(db);
  assert.deepEqual(receipts.inspect(session, intent.target), {status: 'acceptance_unknown', authorization: 'not_granted'});
  assert.throws(() => f.start(db, {}, undefined, evidenceConfig).record(session, target), /stale_revision/);
  assert.equal(receipts.readDispatchReceipt({...intent.binding.scope, ...intent.binding}), null);
  assert.deepEqual(f.snapshot(db), before);
  assert.equal(dispatchRows(db).length, 1);
  assert.equal(dispatchRows(db)[0].response_id, null);
});

test('a trusted acceptance after cancellation is durable and composes with the response evaluator', async t => {
  const f = fixture(t);
  const intent = await recordDispatchIntent(f);
  f.journal.append(scope, 'cancel', {taskId: 't1', expectedRevision: 1, type: 'cancel_requested'});
  await completion(f.db, async binding => ({...verifiedOutcome(binding), outcome: 'uncertain'}))
    .recordStopping(session, {...completionTarget, expectedRevision: 2});
  const before = f.snapshot();
  const first = dispatchReceipts(f.open()).recordAcceptance(session, intent.target, intent.response);
  assert.deepEqual(first, {status: 'acceptance_recorded', authorization: 'not_granted'});

  f.db.close();
  const db = f.open(), receipts = dispatchReceipts(db);
  assert.deepEqual(receipts.recordAcceptance(session, intent.target, intent.response), first);
  let metering = null;
  const evaluator = createOpenAIResponseEvidence({projectRef: evidenceConfig.projectRef,
    readDispatchReceipt: receipts.readDispatchReceipt,
    readResponse: async request => {
      assert.deepEqual(request, {projectRef: evidenceConfig.projectRef, responseId: intent.response.id});
      return {object: 'response', id: request.responseId, model: intent.response.model,
        metadata: {bor_dispatch_correlation: intent.response.correlation}, status: 'cancelled', usage: metering};
    }
  });
  assert.deepEqual(await evaluator.inspect(intent.binding),
    {status: 'terminal_usage_unverified', providerStatus: 'cancelled', authorization: 'not_granted'});
  const service = createLocalBudgetRecovery(db, {usageSalt: 'synthetic-only', providerEvidence: evaluator});
  const stopping = {...completionTarget, expectedRevision: 3};
  const observation = {taskId: 't1', revision: 3, budget: 'held', authorization: 'not_granted', providerStatus: 'cancelled'};
  assert.deepEqual(await service.inspectStoppingProvider(session, stopping),
    {...observation, status: 'provider_cancelled_usage_unverified'});
  metering = {input_tokens: 2, output_tokens: 1, total_tokens: 3};
  assert.deepEqual(await service.inspectStoppingProvider(session, stopping),
    {...observation, status: 'provider_cancelled_usage_observed', usage: {inputTokens: 2, outputTokens: 1, totalTokens: 3}});
  assert.equal(createTaskJournal(db).read(scope).status, 'reconciliation_required');
  assert.deepEqual(f.snapshot(db), before);
  assert.equal(dispatchRows(db).length, 1);
});

test('stopping provider diagnosis requires a scoped cancellation and rechecks the held reservation', async t => {
  const f = fixture(t);
  const intent = await recordDispatchIntent(f);
  dispatchReceipts(f.db).recordAcceptance(session, intent.target, intent.response);
  let reads = 0;
  const providerEvidence = createOpenAIResponseEvidence({projectRef: evidenceConfig.projectRef,
    readDispatchReceipt: dispatchReceipts(f.db).readDispatchReceipt,
    readResponse: async ({responseId}) => {
      reads++;
      f.db.prepare('UPDATE daily_usage SET units=0 WHERE subject=?').run(f.claims()[0].receipt_marker);
      return {object: 'response', id: responseId, model: intent.response.model, status: 'cancelled',
        metadata: {bor_dispatch_correlation: intent.response.correlation}, usage: null};
    }
  });
  const service = createLocalBudgetRecovery(f.db, {usageSalt: 'synthetic-only', providerEvidence});
  assert.equal((await service.inspectStoppingProvider(session, completionTarget)).status, 'await_execution_evidence');
  await assert.rejects(service.inspectStoppingProvider({id: 'u2'}, completionTarget), /journal_not_found/);
  assert.equal(reads, 0);
  f.journal.append(scope, 'cancel', {taskId: 't1', expectedRevision: 1, type: 'cancel_requested'});
  const stopped = {...completionTarget, expectedRevision: 2};
  assert.deepEqual(await service.inspectStoppingProvider(session, stopped),
    {taskId: 't1', revision: 2, status: 'reconciliation_required', budget: 'unverified', authorization: 'not_granted'});
  assert.equal(reads, 1);
  assert.deepEqual(completionRows(f.db), []);
  assert.deepEqual(records(f.db), []);
});

test('acceptance exact replay is allowed but another response ID, run or owner cannot replace it', async t => {
  const f = fixture(t);
  const first = await recordDispatchIntent(f);
  const second = await recordDispatchIntent(f, {...target, taskId: 't2'});
  const receipts = dispatchReceipts(f.db);
  assert.throws(() => receipts.recordAcceptance({id: 'u2'}, first.target, first.response), /journal_not_found/);
  assert.throws(() => receipts.recordAcceptance(session, {...first.target, runId: 'wrong'}, first.response), /dispatch_intent_unavailable/);
  for (const change of [{projectRef: 'wrong'}, {model: 'wrong'}, {correlation: second.response.correlation}]) {
    assert.throws(() => receipts.recordAcceptance(session, first.target, {...first.response, ...change}), /dispatch_acceptance_unverified/);
  }
  receipts.recordAcceptance(session, first.target, first.response);
  assert.throws(() => receipts.recordAcceptance(session, first.target, {...first.response, id: 'resp_other'}), /dispatch_acceptance_conflict/);
  assert.throws(() => dispatchReceipts(f.open()).recordAcceptance(session, second.target,
    {...second.response, id: first.response.id}), /UNIQUE constraint failed/);
  assert.equal(receipts.inspect(session, second.target).status, 'acceptance_unknown');
});

test('over-budget bounds and journal failures roll back the dispatch intent with the start', async t => {
  const f = fixture(t);
  await f.service().reserve(session, target);
  const before = f.snapshot();
  assert.throws(() => f.start(f.db, {}, undefined, {...evidenceConfig, outputBound: 4}).record(session, target),
    /dispatch_bounds_exceed_reservation/);
  f.db.exec("CREATE TRIGGER reject_dispatch_start BEFORE INSERT ON core_task_events BEGIN SELECT RAISE(ABORT,'fixture_start_failure'); END");
  assert.throws(() => f.start(f.db, {}, undefined, evidenceConfig).record(session, target), /fixture_start_failure/);
  assert.equal(f.journal.read(scope).revision, 0);
  assert.deepEqual(dispatchRows(f.db), []);
  assert.deepEqual(f.snapshot(), before);
});

test('an acceptance write interrupted before commit leaves the same unresolved intent', async t => {
  const f = fixture(t);
  const intent = await recordDispatchIntent(f);
  const receipts = dispatchReceipts(f.db);
  f.db.exec("CREATE TRIGGER reject_acceptance BEFORE UPDATE ON core_local_openai_dispatches BEGIN SELECT RAISE(ABORT,'fixture_acceptance_failure'); END");
  assert.throws(() => receipts.recordAcceptance(session, intent.target, intent.response), /fixture_acceptance_failure/);
  assert.equal(dispatchReceipts(f.open()).inspect(session, intent.target).status, 'acceptance_unknown');
  f.db.exec('DROP TRIGGER reject_acceptance');
  assert.equal(dispatchReceipts(f.open()).recordAcceptance(session, intent.target, intent.response).status, 'acceptance_recorded');
});

// The same revision and receipt do not prove the plan still matches the
// lifecycle snapshot used to obtain measured usage.
test('settlement rejects same-revision plan replacement during evidence read',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);
 const before=f.snapshot(),other=f.open();
 await assert.rejects(settlement(f.db,async binding=>{
  other.prepare("UPDATE core_task_journals SET plan_json=json_set(plan_json,'$[0].capability','chat') WHERE user_id=? AND workspace_id=? AND task_id=?").run(scope.userId,scope.workspaceId,scope.taskId);
  return measured(binding);
 }).settle(session,settleTarget),/settlement_binding_changed|settlement_unavailable/);
 assert.deepEqual(f.snapshot(),before);assert.deepEqual(records(f.db),[]);
});

test('dispatch-bound settlement requires exact accepted response and reserved token bounds',async t=>{
 const f=fixture(t),intent=await recordDispatchIntent(f);
 dispatchReceipts(f.db).recordAcceptance(session,intent.target,intent.response);
 await completion(f.db).record(session,completionTarget);
 const before=f.snapshot();
 const exact=b=>({...measured(b),inputBound:evidenceConfig.inputBound,outputBound:evidenceConfig.outputBound,response:{...measured(b).response,id:intent.response.id}});
 for(const mutate of [b=>({...exact(b),response:{...exact(b).response,id:'resp_wrong'}}),b=>({...exact(b),inputBound:8}),b=>({...exact(b),outputBound:4})]){
  await assert.rejects(settlement(f.db,async b=>mutate(b)).settle(session,settleTarget),/dispatch_receipt_unverified/);
  assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
 }
 assert.equal((await settlement(f.db,async b=>exact(b)).settle(session,settleTarget)).actualMicroUsd,3);
});
test('dispatch-bound settlement rejects missing acceptance before invoking verifier',async t=>{
 const f=fixture(t);await recordDispatchIntent(f);await completion(f.db).record(session,completionTarget);
 const before=f.snapshot();let calls=0;
 await assert.rejects(settlement(f.db,async b=>{calls++;return measured(b);}).settle(session,settleTarget),/dispatch_receipt_unverified/);
 assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
});
test('dispatch-bound settlement rejects receipt mutation during evidence lookup',async t=>{
 const f=fixture(t),intent=await recordDispatchIntent(f);dispatchReceipts(f.db).recordAcceptance(session,intent.target,intent.response);await completion(f.db).record(session,completionTarget);
 const before=f.snapshot();
 await assert.rejects(settlement(f.db,async b=>{
  f.db.exec("UPDATE core_local_openai_dispatches SET response_id='resp_replaced'");
  return {...measured(b),inputBound:evidenceConfig.inputBound,outputBound:evidenceConfig.outputBound,response:{...measured(b).response,id:intent.response.id}};
 }).settle(session,settleTarget),/settlement_binding_changed/);
 assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
});

test('strict settlement rejects missing dispatch intent before verifier or debit',async t=>{
 const f=fixture(t);await f.service().reserve(session,target);await verifiedFinish(f);
 const before=f.snapshot();let calls=0;
 const strict=createLocalTaskSettlement(f.db,{verifyUsage:async b=>{calls++;return measured(b);},usageSalt:'synthetic-only',modelId:'fixture-luna',rateVersion:'fixture-v1',rates:[1000000n,1000000n]});
 await assert.rejects(strict.settle(session,settleTarget),/dispatch_receipt_unverified/);
 assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
});
test('strict settlement rejects accepted dispatch deleted before evidence read',async t=>{
 const f=fixture(t),intent=await recordDispatchIntent(f);dispatchReceipts(f.db).recordAcceptance(session,intent.target,intent.response);await completion(f.db).record(session,completionTarget);
 f.db.exec('DELETE FROM core_local_openai_dispatches');const before=f.snapshot();let calls=0;
 const strict=createLocalTaskSettlement(f.db,{verifyUsage:async b=>{calls++;return measured(b);},usageSalt:'synthetic-only',modelId:'fixture-luna',rateVersion:'fixture-v1',rates:[1000000n,1000000n]});
 await assert.rejects(strict.settle(session,settleTarget),/dispatch_receipt_unverified/);
 assert.equal(calls,0);assert.deepEqual(f.snapshot(),before);assert.equal(records(f.db).length,0);
});
