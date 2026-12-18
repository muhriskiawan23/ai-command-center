import test from 'node:test';
import {createCoreOpenAIAgentAdapter} from '../src/core/openai-agent-lifecycle-adapter.js';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createOfflineCommercialHoldVerifier} from '../evaluation/core-agent-commercial-dispatch-fence.js';
import {createOfflineAgentCommercialCoordinator} from '../evaluation/core-agent-commercial-coordination.js';
import {createOfflineAgentCommercialSettlement} from '../evaluation/core-agent-commercial-settlement-rehearsal.js';
import {createSyntheticPinnedResponsesUsage} from '../evaluation/core-responses-pinned-usage-rehearsal.js';
import {createSyntheticResponsesSender} from '../evaluation/core-responses-send-rehearsal.js';
import {createSyntheticResponsesCountReader} from '../evaluation/core-responses-count-rehearsal.js';
import {createBoundedResponsesRehearsal} from '../evaluation/core-bounded-responses-rehearsal.js';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest,agentApprovalProposalDigest} from '../evaluation/core-approval.js';
import {createD1AgentBudget,agentBudgetOperationKey} from '../evaluation/core-d1-agent-budget.js';
import {agentMeteredAcceptanceDigest} from '../evaluation/core-d1-agent-metered.js';
import {createD1AgentRun,agentExternalDigests,agentExternalReceiptRef} from '../evaluation/core-d1-agent-run.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},hash='d'.repeat(64);
const action='agent.external.fixture_write';
const counter='provider:openai:backup:text:global:micro-usd';
const budgetEnv={USAGE_SALT:'synthetic-only',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',
 BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.0001',BOR_LUNA_TEXT_POOL_USER:'0.0001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',
 BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.00002',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.00004'};
function fixture(t,companyCap=null,owner='u1'){
 const scope={userId:owner,workspaceId:'w1',taskId:'t1'};
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u2'); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);");
 for(const name of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-agent-budget-bindings.sql','evaluation/core-agent-external-claims.sql','evaluation/core-agent-response-pins.sql'])
  raw.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
 // QA-only: exercise the exact anti-REPLACE overlay with the existing Agent runtime suite.
 raw.exec(readFileSync(new URL('../evaluation/reconciliation/core-agent-budget-binding-no-replace.sql',import.meta.url),'utf8'));
 raw.prepare('INSERT INTO users VALUES(?)').run(owner);
 raw.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash,owner,4102444800);
 raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('w1',owner,'One',1);
 for(const [task,r] of [['t1','r1'],['t2','r2']])raw.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(task,owner,'w1',r,1);
 const registry=createCoreRegistry([{key:action,effect:'write',dataClass:'public',permission:'fixture.write',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 const journal=createTaskJournal(raw,{budgetRegistry:registry});
 let now=Date.UTC(2026,11,4,23,59),allowed=true,inputBound=6,outputBound=4,hook=null;
 const targets=['t1','t2'].map(taskId=>{
  const s={...scope,taskId},stepId='a',approvalId='ap1';
  journal.create(s,{steps:[{id:stepId,capability:'agent',action,dependsOn:[]}]});
  journal.append(s,'wait',{taskId,expectedRevision:0,type:'wait_for_approval',stepId});
  journal.append(s,'seen',{taskId,expectedRevision:1,type:'approval_observed',stepId,approvalRef:approvalId});
  const proposal={...s,stepId,action,expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(journal.read(s)),
   targetDigest:'a'.repeat(64),actionDigest:'b'.repeat(64),runId:'run1'};
  Object.assign(proposal,agentExternalDigests(action,'fixture-adapter','target','write-marker'));
  proposal.admissionRef=agentBudgetOperationKey(proposal);
  createAgentApprovalStore(raw).recordVerifiedApproval(proposal,approvalId,now-1000,now+300000);
  return {workspaceId:s.workspaceId,taskId,approvalId,proposal,eventId:'start1'};
 });
 const statement=(sql,args=[])=>({sql,args,bind:(...a)=>statement(sql,a),all:async()=>({results:raw.prepare(sql).all(...args)})});
 const d1={prepare:sql=>statement(sql),async batch(list){
  await Promise.resolve();
  if(hook&&list.some(s=>/^\s*(INSERT|UPDATE|WITH requested|WITH current_proof)/.test(s.sql))){const fn=hook;hook=null;fn();}
  raw.exec('BEGIN IMMEDIATE');
  try{
   const out=list.map(s=>({results:/\?1\b/.test(s.sql)?raw.prepare(s.sql).all(Object.fromEntries(s.args.map((v,i)=>['?'+(i+1),v]))):raw.prepare(s.sql).all(...s.args)}));
   raw.exec('COMMIT');return out;
  }catch(e){raw.exec('ROLLBACK');throw e;}
 }};
 const companyFinance=companyCap===null?null:{rehearsal:true,termId:'term-u1'};
 if(companyFinance){
  for(const file of ['company-expense-ledger-offline.sql','company-funding-envelope-offline.sql','company-cash-movements-offline.sql','company-source-journal-offline.sql','core-agent-company-finance-offline.sql'])raw.exec(readFileSync(new URL('../evaluation/'+file,import.meta.url),'utf8'));
  raw.prepare('INSERT INTO company_funding_envelope_fixture VALUES(1,?)').run(companyCap);
  raw.prepare('INSERT INTO company_credit_terms VALUES(?,?,?,?,?,?,?)').run('term-u1','order-u1','u1','basic',now-1000,now-1000+2592000000,500000);
 }
 const auth={session:{id:owner},sessionHash:hash};
 const service=(extra={})=>createD1AgentBudget(d1,{registry,authorize:()=>allowed,quote:()=>({verified:true,standardTextOnly:true,provider:'openai',modelId:'fixture-luna',inputBound,outputBound}),
  clock:()=>now,budgetEnv,lunaModelId:'fixture-luna',rateVersion:'fixture-v1',rates:[1000000n,1000000n],companyFinance,...extra});
 const reserve=(target=targets[0],extra={})=>service(extra).reserve(auth,target);
 const usage=()=>raw.prepare('SELECT day,subject,units FROM daily_usage ORDER BY day,subject').all();
 const claims=()=>raw.prepare('SELECT * FROM core_task_budget_reservations').all();
 const bindings=()=>raw.prepare('SELECT * FROM core_agent_budget_bindings').all();
 return {raw,d1,journal,registry,auth,targets,reserve,service,usage,claims,bindings,companyFinance,deny:()=>allowed=false,setBounds:(i,o)=>{inputBound=i;outputBound=o;},
  advance:ms=>now+=ms,clock:()=>now,hook:fn=>hook=fn};
}
test('approved Agent reserves exact bounded micro-USD in existing shared counters without dispatch',async t=>{
 const f=fixture(t),result=await f.reserve();
 assert.equal(result.status,'reserved');assert.equal(result.reservedMicroUsd,10);assert.equal(result.authorization,'not_granted');assert.equal(result.retryAllowed,false);
 assert.equal(f.claims().length,1);assert.equal(f.bindings().length,1);
 assert.equal(f.bindings()[0].input_bound,6);assert.equal(f.bindings()[0].output_bound,4);
 assert.equal(f.claims()[0].operation_key,f.targets[0].proposal.admissionRef);
 assert.equal(f.usage().length,4);assert.ok(f.usage().every(x=>x.units===10));
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_budget_account_pins').get().n,1);
 assert.equal(f.journal.read(scope).revision,2);assert.equal(f.raw.prepare('SELECT consumed_at FROM core_action_approvals WHERE task_id=?').get('t1').consumed_at,null);
 assert.doesNotMatch(JSON.stringify(result),/receipt|fixture-luna|provider:openai/);
});
test('concurrent or repeated Agent reservations cannot double charge, including UTC rollover',async t=>{
 const f=fixture(t);
 const results=await Promise.allSettled([f.reserve(),f.reserve()]);
 assert.equal(results.filter(x=>x.status==='fulfilled'&&x.value.status==='reserved').length,1);
 assert.equal(f.claims().length,1);const before=f.usage();
 await assert.rejects(f.reserve());f.advance(120000);await assert.rejects(f.reserve());assert.deepEqual(f.usage(),before);
});
test('Agent cap denial rolls back all counters and metadata',async t=>{
 const f=fixture(t);f.raw.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run('2026-12-04',counter,95,1);
 const before=f.usage();await assert.rejects(f.reserve());assert.deepEqual(f.usage(),before);assert.equal(f.claims().length,0);assert.equal(f.bindings().length,0);
});
test('Agent binding insert failure rolls back reservation, pin and counters',async t=>{
 const f=fixture(t);
 f.raw.exec("CREATE TRIGGER reject_binding BEFORE INSERT ON core_agent_budget_bindings BEGIN SELECT RAISE(ABORT,'fixture_binding_error'); END;");
 await assert.rejects(f.reserve(),/fixture_binding_error/);
 assert.deepEqual(f.usage(),[]);assert.deepEqual(f.claims(),[]);assert.deepEqual(f.bindings(),[]);
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_budget_account_pins').get().n,0);
});
test('Agent reservation rejects revoked session, changed approval or foreign owner',async t=>{
 const f=fixture(t),target=f.targets[0];
 await assert.rejects(f.service().reserve({session:{id:'u2'},sessionHash:hash},target),/invalid_agent_budget_target/);
 await assert.rejects(f.reserve({...target,proposal:{...target.proposal,actionDigest:'e'.repeat(64)}}),/approval_unavailable/);
 f.hook(()=>f.raw.exec('DELETE FROM sessions'));
 await assert.rejects(f.reserve());assert.deepEqual(f.usage(),[]);assert.deepEqual(f.claims(),[]);
});
test('Agent reservation rejects denied policy, unknown quote or out-of-bound cost',async t=>{
 const f=fixture(t);
 await assert.rejects(f.reserve(f.targets[0],{quote:()=>({verified:false})}),/quote_required/);
 f.setBounds(21,1);await assert.rejects(f.reserve(),/quote_outside_policy/);
 f.setBounds(6,4);f.deny();await assert.rejects(f.reserve(),/permission_denied/);
 assert.deepEqual(f.usage(),[]);
});
test('Agent policy or history rewrite during reservation denies charge',async t=>{
 const f=fixture(t);
 f.hook(()=>f.raw.exec("UPDATE core_task_events SET event_id='rewritten' WHERE task_id='t1' AND revision=1"));
 await assert.rejects(f.reserve());assert.deepEqual(f.usage(),[]);assert.deepEqual(f.claims(),[]);
});
test('Agent reservations share the existing provider and account ceilings across tasks',async t=>{
 const f=fixture(t);await f.reserve();await f.reserve(f.targets[1]);
 assert.equal(f.claims().length,2);assert.equal(f.usage().find(x=>x.subject===counter).units,20);
 const before=f.usage();f.raw.exec("DELETE FROM core_tasks WHERE id='t1'");assert.deepEqual(f.usage(),before);
});
test('reserved Agent cannot bypass the existing unmetered start path',async t=>{
 const f=fixture(t);await f.reserve();
 await assert.rejects(createD1AgentRun(f.d1,{clock:f.clock}).start(f.auth,f.targets[0]),/reserved_budget_adapter_required/);
 assert.equal(f.journal.read(scope).revision,2);assert.equal(f.raw.prepare('SELECT consumed_at FROM core_action_approvals WHERE task_id=?').get('t1').consumed_at,null);
});

test('pre-start Agent cancellation releases existing counters exactly once on original UTC day',async t=>{
 const f=fixture(t),target=f.targets[0];await f.reserve();
 await createD1AgentRun(f.d1,{clock:f.clock}).cancel(f.auth,{...target,eventId:'cancel1',expectedRevision:2});
 f.advance(120000);
 const cancel={...target,expectedRevision:3};
 const result=await f.service().releaseCancelled(f.auth,cancel);
 assert.equal(result.status,'cancelled_reservation_released');
 assert.equal(f.usage().length,4);assert.ok(f.usage().every(x=>x.day==='2026-12-04'&&x.units===0));
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_budget_cancellation_releases').get().n,1);
 const before=f.usage();assert.equal((await f.service().releaseCancelled(f.auth,cancel)).status,'cancelled_reservation_released');assert.deepEqual(f.usage(),before);
});
test('Agent release rejects missing cancellation, revoked session and consumed approval',async t=>{
 const f=fixture(t),target=f.targets[0],cancel={...target,expectedRevision:3};await f.reserve();
 const before=f.usage();await assert.rejects(f.service().releaseCancelled(f.auth,cancel));assert.deepEqual(f.usage(),before);
 await createD1AgentRun(f.d1,{clock:f.clock}).cancel(f.auth,{...target,eventId:'cancel1',expectedRevision:2});
 f.raw.prepare('UPDATE core_action_approvals SET consumed_at=issued_at WHERE task_id=?').run('t1');
 await assert.rejects(f.service().releaseCancelled(f.auth,cancel));assert.deepEqual(f.usage(),before);
 const g=fixture(t);await g.reserve();
 await createD1AgentRun(g.d1,{clock:g.clock}).cancel(g.auth,{...g.targets[0],eventId:'cancel1',expectedRevision:2});
 g.hook(()=>g.raw.exec('DELETE FROM sessions'));
 await assert.rejects(g.service().releaseCancelled(g.auth,{...g.targets[0],expectedRevision:3}));
 assert.ok(g.usage().every(x=>x.units===10));
});

const requestId='resp_fixture_usage';
function meteredRunner(f,{verifyUsage,invoke,verifyEffect,request=requestId,permission=()=>true,responseProject,splitCommercial=false,verifyCommercialHold}={}){
 let dispatched=0,observed=null;
 const runner=createD1AgentRun(f.d1,{clock:f.clock,leaseMs:180000,registry:f.registry,authorizeExternal:permission,
  meteredConfig:{rehearsal:true,usageSalt:budgetEnv.USAGE_SALT,modelId:'fixture-luna',rateVersion:'fixture-v1',rates:[1000000n,1000000n],
   companyFinance:f.companyFinance,splitCommercial,verifyCommercialHold,verifyUsage:verifyUsage??(async b=>usageProof(b,request))},
  externalAdapters:[{action,adapterId:'fixture-adapter',responseProject,
   invoke:invoke??(async b=>{
    dispatched++;observed=b;
    assert.equal(b.budget.inputBound,6);assert.equal(b.budget.outputBound,4);assert.equal(b.budget.reservedMicroUsd,10);
    return {accepted:true,receiptRef:b.receiptRef,providerRequestId:request,
     acceptanceDigest:agentMeteredAcceptanceDigest(b.proposalDigest,b.receiptRef,b.budget.modelId,request)};
   }),
   verify:verifyEffect??(async b=>observed?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null)
  }]
 });
 return {runner,calls:()=>dispatched};
}
function usageProof(b,request=requestId){
 return {...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'completed',
  response:{id:request,model:b.modelId,usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}}};
}
function externalTarget(t){
 return {...t,eventId:'finish1',receiptRef:agentExternalReceiptRef(t.proposal,'fixture-adapter'),expectedRevision:3,
  targetBytes:'target',actionBytes:'write-marker'};
}
async function meteredEvidence(f,opts={},task=f.targets[0]){
 const {runner,calls}=meteredRunner(f,opts);
 await f.reserve(task);
 assert.equal((await runner.start(f.auth,task)).status,'start_recorded');
 const target=externalTarget(task);
 assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_acceptance_recorded');
 const proof=await runner.recordVerifiedEvidence(f.auth,target);
 assert.equal(proof.status,'effect_recorded');
 return {runner,calls,target:{...target,observationDigest:proof.observationDigest}};
}
const settlements=f=>f.raw.prepare('SELECT * FROM core_task_budget_settlements').all();
const completions=f=>f.raw.prepare('SELECT * FROM core_task_budget_completions').all();
const replayGuards=f=>f.raw.prepare('SELECT * FROM core_task_budget_response_guard').all();
test('metered Agent reserves, consumes approval, dispatches once and settles exact independently measured usage',async t=>{
 const f=fixture(t),{runner,calls,target}=await meteredEvidence(f);
 assert.equal(calls(),1);assert.ok(f.usage().every(x=>x.units===10));
 assert.equal(f.journal.read(scope).status,'running');
 const result=await runner.finishVerified(f.auth,target);
 assert.equal(result.status,'finish_recorded');assert.equal(result.actualMicroUsd,3);assert.equal(result.budget,'settled');
 assert.equal(f.journal.read(scope).status,'succeeded');assert.match(f.journal.read(scope).steps[0].receiptRef,/^completion:/);
 assert.equal(settlements(f).length,1);assert.equal(settlements(f)[0].actual_micro_usd,3);
 assert.equal(completions(f).length,1);assert.equal(replayGuards(f).length,1);
 const marker=f.claims()[0].receipt_marker;
 assert.ok(f.usage().every(x=>x.units===(x.subject===marker?0:3)));
 const before=f.usage();await assert.rejects(runner.finishVerified(f.auth,target));assert.deepEqual(f.usage(),before);
});
test('metered Agent cannot start or dispatch without exact reservation and cannot spend an old UTC day',async t=>{
 const f=fixture(t),{runner,calls}=meteredRunner(f),task=f.targets[0];
 await assert.rejects(runner.start(f.auth,task));assert.equal(calls(),0);
 await f.reserve();await runner.start(f.auth,task);f.advance(61000);
 await assert.rejects(runner.executeExternal(f.auth,externalTarget(task)));assert.equal(calls(),0);
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_agent_external_claims').get().n,0);
 assert.ok(f.usage().every(x=>x.units===10));
});
test('metered Agent may settle on original reservation day after UTC rollover',async t=>{
 const f=fixture(t),{runner,target}=await meteredEvidence(f);
 f.advance(61000); // refresh evidence is intentionally not automatic
 await assert.rejects(runner.finishVerified(f.auth,target));assert.ok(f.usage().every(x=>x.units===10));
 // A second fixture records the independently observed effect after rollover.
 const g=fixture(t),{runner:r}=meteredRunner(g);
 await g.reserve();await r.start(g.auth,g.targets[0]);
 const tx=externalTarget(g.targets[0]);await r.executeExternal(g.auth,tx);
 g.advance(61000);const p=await r.recordVerifiedEvidence(g.auth,tx);
 assert.equal(p.status,'effect_recorded');
 assert.equal((await r.finishVerified(g.auth,{...tx,observationDigest:p.observationDigest})).actualMicroUsd,3);
 assert.ok(g.usage().every(x=>x.day==='2026-12-04'));
});
test('metered Agent rejects wrong provider identity, incomplete proof and out-of-bound usage without refund',async t=>{
 for(const mode of ['wrong-id','not-final','over-bound','wrong-binding']){
  const f=fixture(t),{runner,target}=await meteredEvidence(f,{verifyUsage:async b=>{
   const proof=usageProof(b,mode==='wrong-id'?'resp_other':requestId);
   if(mode==='not-final')proof.final=false;
   if(mode==='over-bound')proof.response.usage={prompt_tokens:7,completion_tokens:1,total_tokens:8};
   if(mode==='wrong-binding')proof.pricingDigest='f'.repeat(64);
   return proof;
  }});
  await assert.rejects(runner.finishVerified(f.auth,target),/usage_unverified/);
  assert.equal(settlements(f).length,0);assert.equal(completions(f).length,0);assert.ok(f.usage().every(x=>x.units===10));
  assert.equal(f.journal.read(scope).status,'running');
 }
});
test('metered Agent settlement rollback retains every counter and leaves evidence unconsumed',async t=>{
 const f=fixture(t),{runner,target}=await meteredEvidence(f);
 f.raw.exec("CREATE TRIGGER fail_settlement BEFORE INSERT ON core_task_budget_settlements BEGIN SELECT RAISE(ABORT,'fixture_settlement_error'); END;");
 const before=f.usage();await assert.rejects(runner.finishVerified(f.auth,target),/fixture_settlement_error/);
 assert.deepEqual(f.usage(),before);assert.equal(replayGuards(f).length,0);assert.equal(completions(f).length,0);
 assert.equal(f.raw.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,null);
 assert.equal(f.journal.read(scope).revision,3);
});
test('metered Agent concurrent finish settles one time and rejects provider replay across tasks',async t=>{
 const f=fixture(t),{runner,target}=await meteredEvidence(f);
 const results=await Promise.allSettled([runner.finishVerified(f.auth,target),runner.finishVerified(f.auth,{...target,eventId:'finish2'})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(settlements(f).length,1);
 const other=await meteredEvidence(f,{},f.targets[1]);const before=f.usage();
 await assert.rejects(other.runner.finishVerified(f.auth,other.target));assert.deepEqual(f.usage(),before);
 assert.equal(settlements(f).length,1);assert.equal(replayGuards(f).length,1);
 assert.equal(f.journal.read({...scope,taskId:'t2'}).status,'running');
});
test('metered Agent missing acceptance or lost response retains full reservation and never retries',async t=>{
 const f=fixture(t),{runner}=meteredRunner(f,{invoke:async()=>{throw Error('lost');}});
 await f.reserve();await runner.start(f.auth,f.targets[0]);
 const target=externalTarget(f.targets[0]);assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_outcome_unknown');
 await assert.rejects(runner.executeExternal(f.auth,target));
 assert.equal((await runner.recordVerifiedEvidence(f.auth,target)).status,'evidence_unavailable');
 f.advance(180000);assert.equal((await runner.recoverInterrupted(scope)).status,'reconciliation_required');
 assert.ok(f.usage().every(x=>x.units===10));assert.equal(settlements(f).length,0);
 await assert.rejects(f.service().releaseCancelled(f.auth,{...f.targets[0],expectedRevision:3}));
});

test('metered Agent rechecks session and cancellation after independent usage verification',async t=>{
 for(const mode of ['revoked','cancelled']){
  const f=fixture(t);let mutate;
  const {runner,target}=await meteredEvidence(f,{verifyUsage:async b=>{await mutate();return usageProof(b);}});
  const before=f.usage();
  mutate=mode==='revoked'?()=>f.raw.exec('DELETE FROM sessions'):()=>runner.cancel(f.auth,{...target,eventId:'cancel2',expectedRevision:3});
  await assert.rejects(runner.finishVerified(f.auth,target));
  assert.deepEqual(f.usage(),before);assert.equal(settlements(f).length,0);
  assert.equal(f.raw.prepare('SELECT finalized_revision FROM core_agent_effect_observations').get().finalized_revision,null);
 }
});

const companyExposure=f=>f.raw.prepare('SELECT * FROM company_funding_exposure_fixture').get();
const companyReceipts=f=>f.raw.prepare('SELECT * FROM company_expense_receipts').all();
test('metered Agent reserves company funds and posts exact verified expense with finish and source journal',async t=>{
 const f=fixture(t,500100),{runner,target}=await meteredEvidence(f);
 assert.equal(companyExposure(f).pending_exposure,10);assert.equal(companyReceipts(f).length,0);
 const result=await runner.finishVerified(f.auth,target);assert.equal(result.actualMicroUsd,3);
 assert.equal(companyExposure(f).pending_exposure,0);assert.equal(companyExposure(f).recorded_cost,3);assert.equal(companyExposure(f).credit_liability,499997);
 const [r]=companyReceipts(f);assert.equal(r.job_id,f.targets[0].proposal.admissionRef);assert.equal(r.receipt_id,settlements(f)[0].provider_request_digest);assert.equal(r.cost_micro_usd,3);
 assert.equal(f.raw.prepare('SELECT micro_usd FROM company_source_journal').get().micro_usd,3);assert.equal(f.journal.read(scope).status,'succeeded');
 await assert.rejects(runner.finishVerified(f.auth,target));assert.equal(companyReceipts(f).length,1);
});
test('company cap denial rolls back provider counters; company booking failure rolls back Agent finish',async t=>{
 const f=fixture(t,500009);await assert.rejects(f.reserve(),/company funding/);assert.deepEqual(f.usage(),[]);assert.deepEqual(f.claims(),[]);assert.equal(companyExposure(f).pending_exposure,0);
 const g=fixture(t,500100),{runner,target}=await meteredEvidence(g);g.raw.exec("CREATE TRIGGER reject_company_receipt BEFORE INSERT ON company_expense_receipts BEGIN SELECT RAISE(ABORT,'company booking failed'); END");
 await assert.rejects(runner.finishVerified(g.auth,target),/company booking failed/);assert.equal(g.journal.read(scope).status,'running');assert.equal(companyExposure(g).pending_exposure,10);assert.equal(settlements(g).length,0);assert.equal(companyReceipts(g).length,0);assert.ok(g.usage().every(x=>x.units===10));
});
test('company hold released only on exact pre-start cancellation; repeat is idempotent',async t=>{
 const f=fixture(t,500100),target=f.targets[0],cancel={...target,expectedRevision:3};await f.reserve();await assert.rejects(f.service().releaseCancelled(f.auth,cancel));assert.equal(companyExposure(f).pending_exposure,10);
 await createD1AgentRun(f.d1,{clock:f.clock}).cancel(f.auth,{...target,eventId:'cancel1',expectedRevision:2});
 assert.equal((await f.service().releaseCancelled(f.auth,cancel)).status,'cancelled_reservation_released');assert.equal(companyExposure(f).pending_exposure,0);assert.equal(companyExposure(f).recorded_cost,0);assert.equal(companyReceipts(f)[0].receipt_id,'cancel:'+target.proposal.admissionRef);
 f.advance(1000);assert.equal((await f.service().releaseCancelled(f.auth,cancel)).status,'cancelled_reservation_released');assert.equal(companyReceipts(f).length,1);
});
test('uncertain metered Agent retains company hold and cannot release or replay',async t=>{
 const f=fixture(t,500100),{runner}=meteredRunner(f,{invoke:async()=>{throw Error('unknown')}});await f.reserve();await runner.start(f.auth,f.targets[0]);const target=externalTarget(f.targets[0]);assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_outcome_unknown');
 await assert.rejects(runner.executeExternal(f.auth,target));f.advance(180000);await runner.recoverInterrupted(scope);assert.equal(companyExposure(f).pending_exposure,10);assert.equal(companyReceipts(f).length,0);
});

test('installed bridge denies missing reservation config and missing source journal posting',async t=>{
 const f=fixture(t,500100);await assert.rejects(f.reserve(f.targets[0],{companyFinance:null}),/agent company hold required/);assert.deepEqual(f.usage(),[]);
 const {runner,target}=await meteredEvidence(f);f.raw.exec('DROP TRIGGER company_source_post_expense');
 await assert.rejects(runner.finishVerified(f.auth,target),/agent company journal required/);assert.equal(companyReceipts(f).length,0);assert.equal(companyExposure(f).pending_exposure,10);assert.equal(f.journal.read(scope).status,'running');
});

test('installed company bridge denies cancellation without finance configuration atomically',async t=>{
 const f=fixture(t,500100),target=f.targets[0],cancel={...target,expectedRevision:3};await f.reserve();
 await createD1AgentRun(f.d1,{clock:f.clock}).cancel(f.auth,{...target,eventId:'cancel1',expectedRevision:2});
 const before=f.usage();await assert.rejects(f.service({companyFinance:null}).releaseCancelled(f.auth,cancel));
 assert.deepEqual(f.usage(),before);assert.equal(companyExposure(f).pending_exposure,10);assert.equal(companyReceipts(f).length,0);
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_task_budget_cancellation_releases').get().n,0);
 assert.equal((await f.service().releaseCancelled(f.auth,cancel)).status,'cancelled_reservation_released');assert.equal(companyExposure(f).pending_exposure,0);
});

test('bounded Responses request composes with existing atomic Agent reserve, dispatch and settlement fixture',async t=>{
 const f=fixture(t);let calls=0,observed=null;
 const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
  countInput:async q=>({verified:true,requestDigest:q.requestDigest,modelId:q.modelId,inputTokens:6}),
  send:async q=>{
   calls++;const body=JSON.parse(q.serialized);
   assert.equal(body.model,'fixture-luna');assert.equal(body.input[0].content[0].text,'write-marker');assert.equal(body.max_output_tokens,4);
   assert.deepEqual(body.tools,[]);assert.equal(body.service_tier,'default');assert.equal(body.truncation,'disabled');
   observed=q;
   return {object:'response',id:requestId,model:'fixture-luna',service_tier:'default',metadata:{bor_dispatch_correlation:q.correlation}};
  }});
 const {runner,target}=await meteredEvidence(f,{invoke,responseProject:'proj_fixture',verifyEffect:async b=>observed?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null});
 assert.equal(calls,1);assert.equal((await runner.finishVerified(f.auth,target)).actualMicroUsd,3);
 assert.equal(f.journal.read(scope).status,'succeeded');assert.equal(settlements(f).length,1);
});
test('bounded Responses denies mismatched or excessive token proof after claim, never calls send or retries',async t=>{
 for(const mode of ['digest','overbound','expired']){
  const f=fixture(t);let calls=0;
  const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
   countInput:async q=>{if(mode==='expired')f.advance(300000);return {verified:true,requestDigest:mode==='digest'?'f'.repeat(64):q.requestDigest,modelId:q.modelId,inputTokens:mode==='overbound'?7:6};},
   send:async()=>{calls++;throw Error('must not send');}});
  const {runner}=meteredRunner(f,{invoke,responseProject:'proj_fixture'});await f.reserve();await runner.start(f.auth,f.targets[0]);const target=externalTarget(f.targets[0]);
  assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_outcome_unknown');assert.equal(calls,0);
  await assert.rejects(runner.executeExternal(f.auth,target));assert.equal(calls,0);assert.equal(settlements(f).length,0);
  assert.ok(f.usage().every(x=>x.units===10));
 }
});

test('post-count recheck fences cancellation, revoked login, policy denial and exhausted hold before send',async t=>{
 for(const mode of ['cancel','revoked','policy','hold']){
  const f=fixture(t);let calls=0,counts=0,allowed=true,runner,target;
  const countInput=createSyntheticResponsesCountReader({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',fetchImpl:async()=>{
   counts++;
   if(mode==='cancel')await runner.cancel(f.auth,{...target,eventId:'cancel-count',expectedRevision:3});
   if(mode==='revoked')f.raw.exec('DELETE FROM sessions');
   if(mode==='policy')allowed=false;
   if(mode==='hold')f.raw.prepare('UPDATE daily_usage SET units=0 WHERE subject=?').run(f.claims()[0].receipt_marker);
   return Response.json({object:'response.input_tokens',input_tokens:6});
  }});
  const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,countInput,
   send:async()=>{calls++;throw Error('must not send');}});
  ({runner}=meteredRunner(f,{invoke,permission:()=>allowed,responseProject:'proj_fixture'}));await f.reserve();await runner.start(f.auth,f.targets[0]);target=externalTarget(f.targets[0]);
  assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_outcome_unknown');
  assert.equal(counts,1);assert.equal(calls,0);assert.equal(settlements(f).length,0);
  assert.equal(f.raw.prepare('SELECT count(*) n FROM core_agent_external_claims').get().n,1);
  await assert.rejects(runner.executeExternal(f.auth,target));assert.equal(counts,1);assert.equal(calls,0);
 }
});
test('bounded Responses exact count reader composes with claim and send only while authorization remains current',async t=>{
 const f=fixture(t);let counts=0,calls=0,observed=null;
 const countInput=createSyntheticResponsesCountReader({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',fetchImpl:async(url,init)=>{
  counts++;assert.equal(JSON.parse(init.body).input[0].content[0].text,'write-marker');
  return Response.json({object:'response.input_tokens',input_tokens:6});
 }});
 const send=createSyntheticResponsesSender({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',fetchImpl:async(url,init)=>{
  calls++;assert.equal(counts,1);assert.equal(url,'https://api.openai.com/v1/responses');
  const b=JSON.parse(init.body);observed=b;assert.equal(b.input[0].content[0].text,'write-marker');
  return Response.json({object:'response',id:requestId,model:'fixture-luna',service_tier:'default',status:'completed',metadata:b.metadata});
 }});
 const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,countInput,send});
 const {runner,target}=await meteredEvidence(f,{invoke,responseProject:'proj_fixture',verifyEffect:async b=>observed?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null});
 assert.equal(counts,1);assert.equal(calls,1);assert.equal((await runner.finishVerified(f.auth,target)).actualMicroUsd,3);
});

test('Responses identity pin and acceptance commit together, and pin insertion failure retains hold',async t=>{
 for(const broken of [false,true]){
  const f=fixture(t);let calls=0;
  const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
   countInput:async q=>({verified:true,requestDigest:q.requestDigest,modelId:q.modelId,inputTokens:6}),
   send:async q=>{calls++;return {object:'response',id:requestId,model:'fixture-luna',service_tier:'default',metadata:{bor_dispatch_correlation:q.correlation}};}});
  const {runner}=meteredRunner(f,{invoke,responseProject:'proj_fixture'});await f.reserve();await runner.start(f.auth,f.targets[0]);const target=externalTarget(f.targets[0]);
  if(broken)f.raw.exec("CREATE TRIGGER fail_response_pin BEFORE INSERT ON core_agent_response_pins BEGIN SELECT RAISE(ABORT,'fixture pin failure'); END;");
  assert.equal((await runner.executeExternal(f.auth,target)).status,broken?'dispatch_outcome_unknown':'dispatch_acceptance_recorded');
  assert.equal(calls,1);const claim=f.raw.prepare('SELECT acceptance_digest FROM core_agent_external_claims').get();
  const pins=f.raw.prepare('SELECT * FROM core_agent_response_pins').all();
  if(broken){assert.equal(claim.acceptance_digest,null);assert.equal(pins.length,0);}
  else{assert.equal(pins.length,1);assert.equal(pins[0].response_id,requestId);assert.equal(pins[0].project_ref,'proj_fixture');assert.equal(pins[0].acceptance_digest,claim.acceptance_digest);assert.throws(()=>f.raw.exec("UPDATE core_agent_response_pins SET response_id='resp_other'"),/immutable/);}
  assert.ok(f.usage().every(x=>x.units===10));await assert.rejects(runner.executeExternal(f.auth,target));assert.equal(calls,1);
 }
});

async function pinnedUsageFixture(t,mode='success'){
 const f=fixture(t,500100);let sent=null,reads=0;
 const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
  countInput:async q=>({verified:true,requestDigest:q.requestDigest,modelId:q.modelId,inputTokens:6}),
  send:async q=>{sent=q;return {object:'response',id:requestId,model:'fixture-luna',service_tier:'default',metadata:{bor_dispatch_correlation:q.correlation}};}});
 const verifyUsage=createSyntheticPinnedResponsesUsage(f.d1,{rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',fetchImpl:async(url,init)=>{
  reads++;assert.equal(url,'https://api.openai.com/v1/responses/'+requestId);assert.equal(init.method,'GET');assert.equal(init.headers['OpenAI-Project'],'proj_fixture');
  const v={object:'response',id:requestId,model:'fixture-luna',status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:sent.correlation},tools:[],output:[{type:'message'}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}};
  if(mode==='wrong-id')v.id='resp_other';
  if(mode==='wrong-correlation')v.metadata.bor_dispatch_correlation='f'.repeat(64);
  if(mode==='tool')v.output=[{type:'web_search_call'}];
  if(mode==='tier')v.service_tier='priority';
  if(mode==='in-progress')v.status='in_progress';
  if(mode==='overbound')v.usage={input_tokens:7,output_tokens:1,total_tokens:8};
  if(mode==='no-usage')delete v.usage;
  if(mode==='pin-deleted')f.raw.exec('DELETE FROM core_agent_response_pins');
  return Response.json(v);
 }});
 const {runner,target}=await meteredEvidence(f,{invoke,responseProject:'proj_fixture',verifyUsage,verifyEffect:async b=>sent?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null});
 return {...f,runner,target,reads:()=>reads};
}
test('independent pinned Responses GET proves bounded fixture usage and posts existing company ledger once',async t=>{
 const f=await pinnedUsageFixture(t);
 assert.equal((await f.runner.finishVerified(f.auth,f.target)).actualMicroUsd,3);
 assert.equal(f.reads(),1);assert.equal(settlements(f).length,1);assert.equal(companyReceipts(f).length,1);
 assert.equal(companyExposure(f).pending_exposure,0);assert.equal(companyExposure(f).recorded_cost,3);
 await assert.rejects(f.runner.finishVerified(f.auth,f.target));assert.equal(f.reads(),1);
});
test('independent pinned usage rejects wrong identity, extra tools, tier, incomplete usage and deleted pin without settlement',async t=>{
 for(const mode of ['wrong-id','wrong-correlation','tool','tier','in-progress','overbound','no-usage','pin-deleted']){
  const f=await pinnedUsageFixture(t,mode);
  await assert.rejects(f.runner.finishVerified(f.auth,f.target),/agent_metered_usage_unverified/);
  assert.equal(f.reads(),1);assert.equal(settlements(f).length,0);assert.equal(companyReceipts(f).length,0);
  assert.equal(companyExposure(f).pending_exposure,10);
 }
});

async function splitFinishFixture(t,{mode='valid'}={}){
 const owner='111111',f=fixture(t,null,owner),s={...scope,userId:owner},commercial=commercialFixtureForAgent(t,owner,f.clock());
 f.raw.exec(readFileSync(new URL('../evaluation/core-agent-commercial-coordination.sql',import.meta.url),'utf8'));
 const base=f.targets[0],p=base.proposal,coordTarget={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
 const coordinator=createOfflineAgentCommercialCoordinator({app:f.raw,commercial,rehearsal:true,clock:f.clock,tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000}});
 let sent=null;
 const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
  countInput:async q=>({verified:true,requestDigest:q.requestDigest,modelId:q.modelId,inputTokens:6}),
  send:async q=>{sent=q;return {object:'response',id:requestId,model:'fixture-luna',service_tier:'default',metadata:{bor_dispatch_correlation:q.correlation}};}});
 const {runner}=meteredRunner(f,{invoke,responseProject:'proj_fixture',splitCommercial:true,verifyCommercialHold:createOfflineCommercialHoldVerifier(commercial,{rehearsal:true,clock:f.clock}),verifyEffect:async b=>sent?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null});
 await f.reserve();assert.equal(coordinator.reserve(f.auth,coordTarget).status,'hold_confirmed');await runner.start(f.auth,base);
 const target=externalTarget(base);assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_acceptance_recorded');
 const observed=await runner.recordVerifiedEvidence(f.auth,target);assert.equal(observed.status,'effect_recorded');
 const op=p.admissionRef,hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),digest=hash('fixture acknowledgement evidence');
 const id='agent:'+hash(['commercial-agent-request-v1',op]),receipt='agent-response:'+hash(['openai',requestId]),invoice='split-term',at=f.clock(),actual=mode==='wrong-units'?4:3;
 f.raw.prepare('INSERT INTO core_agent_commercial_settlement_intents VALUES(?,?,?,?,?,?)').run(op,requestId,receipt,digest,actual,at);
 if(mode!=='missing')f.raw.prepare('INSERT INTO core_agent_commercial_settlement_acks VALUES(?,?)').run(op,mode==='wrong-digest'?'f'.repeat(64):hash(['commercial-outcome-v1',id,invoice,owner,receipt,actual,at,digest]));
 return {...f,runner,target:{...target,observationDigest:observed.observationDigest},s};
}
test('metered task finish requires exact split commercial acknowledgement and settles application counters once',async t=>{
 const f=await splitFinishFixture(t);
 const r=await f.runner.finishVerified(f.auth,f.target);assert.equal(r.actualMicroUsd,3);assert.equal(f.journal.read(f.s).status,'succeeded');
 assert.equal(settlements(f).length,1);await assert.rejects(f.runner.finishVerified(f.auth,f.target));assert.equal(settlements(f).length,1);
});
test('metered task finish rejects missing or mismatched commercial acknowledgement',async t=>{
 for(const mode of ['missing','wrong-units','wrong-digest']){
  const f=await splitFinishFixture(t,{mode});
  await assert.rejects(f.runner.finishVerified(f.auth,f.target),/agent_commercial_ack_required/);
  assert.equal(settlements(f).length,0);assert.equal(f.journal.read(f.s).status,'running');assert.ok(f.usage().every(x=>x.units===10));
 }
});

function commercialFixtureForAgent(t,owner,at){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const n of ['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure','dana-review-metering'])raw.exec(readFileSync(new URL('../evaluation/'+n+'.sql',import.meta.url),'utf8'));
 const id='split-term';
 raw.prepare('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,owner,'basic','attempt','merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',at,at+900000,null);
 raw.prepare('UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?').run('reference',id);
 raw.prepare('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)').run('merchant','attempt','reference',id,73381);
 raw.prepare('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)').run(id,'merchant','attempt','reference',JSON.stringify({invoiceId:id,ownerId:owner,merchantId:'merchant',clientId:'client',attemptId:'attempt',providerReference:'reference',sku:'basic',mode:'hosted',catalogVersion:'official-20261209-v1',amountIdr:73381,issuedMs:at,expiresMs:at+900000,paidAtMs:at,commercialEntitlement:false,authorization:'not_granted'}));
 raw.prepare('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)').run(id,'merchant','reference',owner,'basic');
 raw.prepare('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)').run(id,owner,500000,at,at+2592000000,at);
 return raw;
}
test('composed split DB Agent lifecycle posts actual fixture outcome before guarded task finalization; finish rollback recovers without debit replay',async t=>{
 const owner='111111',f=fixture(t,null,owner),s={...scope,userId:owner},commercial=commercialFixtureForAgent(t,owner,f.clock());
 f.raw.exec(readFileSync(new URL('../evaluation/core-agent-commercial-coordination.sql',import.meta.url),'utf8'));
 const base=f.targets[0],p=base.proposal,coordTarget={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
 const coordinator=createOfflineAgentCommercialCoordinator({app:f.raw,commercial,rehearsal:true,clock:f.clock,tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000}});
 let posts=0,gets=0,correlation=null;
 const countInput=createSyntheticResponsesCountReader({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',fetchImpl:async()=>Response.json({object:'response.input_tokens',input_tokens:6})});
 const send=createSyntheticResponsesSender({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',fetchImpl:async(url,init)=>{
  posts++;correlation=JSON.parse(init.body).metadata.bor_dispatch_correlation;
  return Response.json({object:'response',id:requestId,model:'fixture-luna',service_tier:'default',status:'completed',metadata:{bor_dispatch_correlation:correlation}});
 }});
 const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,countInput,send});
 const verifyUsage=createSyntheticPinnedResponsesUsage(f.d1,{rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',fetchImpl:async(url)=>{
  gets++;assert.equal(url,'https://api.openai.com/v1/responses/'+requestId);
  return Response.json({object:'response',id:requestId,model:'fixture-luna',status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:correlation},tools:[],output:[{type:'message'}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 }});
 const {runner}=meteredRunner(f,{invoke,responseProject:'proj_fixture',splitCommercial:true,verifyCommercialHold:createOfflineCommercialHoldVerifier(commercial,{rehearsal:true,clock:f.clock}),verifyUsage,verifyEffect:async b=>correlation?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null});
 await f.reserve();assert.equal(coordinator.reserve(f.auth,coordTarget).status,'hold_confirmed');
 await runner.start(f.auth,base);const target=externalTarget(base);assert.equal((await runner.executeExternal(f.auth,target)).status,'dispatch_acceptance_recorded');
 const observed=await runner.recordVerifiedEvidence(f.auth,target);assert.equal(observed.status,'effect_recorded');const finish={...target,observationDigest:observed.observationDigest};
 await assert.rejects(runner.finishVerified(f.auth,finish),/agent_commercial_ack_required/);
 const pin=f.raw.prepare('SELECT * FROM core_agent_response_pins').get(),r=f.claims()[0],o=f.raw.prepare('SELECT * FROM core_agent_effect_observations').get();
 const settlement=createOfflineAgentCommercialSettlement({app:f.raw,commercial,rehearsal:true,projectRef:'proj_fixture',clock:f.clock,verifyUsage:async req=>{
  const proof=await verifyUsage({scope:s,runId:p.runId,proposalDigest:coordTarget.proposalDigest,receiptRef:target.receiptRef,operationKey:p.admissionRef,pricingDigest:r.pricing_digest,budgetBindingDigest:r.binding_digest,rateVersion:r.rate_version,modelId:r.model_id,inputBound:6,outputBound:4,acceptanceDigest:pin.acceptance_digest,observationDigest:o.observation_digest,bindingDigest:o.binding_digest});
  return proof?{...req,verified:proof.verified,final:proof.final,allIn:proof.allIn,standardTextOnly:proof.standardTextOnly,providerStatus:proof.providerStatus,response:proof.response}:null;
 }});
 assert.equal((await settlement.settle(f.auth,coordTarget)).status,'outcome_confirmed');
 assert.equal(commercial.prepare('SELECT spent_units FROM dana_review_meter_balance').get().spent_units,3);
 f.raw.exec("CREATE TRIGGER fail_app_finish BEFORE INSERT ON core_task_budget_completions BEGIN SELECT RAISE(ABORT,'finish fault'); END;");
 await assert.rejects(runner.finishVerified(f.auth,finish),/finish fault/);assert.equal(settlements(f).length,0);assert.equal(f.journal.read(s).status,'running');
 f.raw.exec('DROP TRIGGER fail_app_finish');
 assert.equal((await settlement.settle(f.auth,coordTarget)).status,'outcome_confirmed');
 assert.equal((await runner.finishVerified(f.auth,finish)).actualMicroUsd,3);assert.equal(f.journal.read(s).status,'succeeded');
 assert.equal(posts,1);assert.equal(gets,4);assert.equal(commercial.prepare('SELECT count(*) n FROM dana_review_meter_outcome').get().n,1);assert.equal(settlements(f).length,1);
});

test('split commercial start and post-count dispatch require current exact hold and deny configuration bypass',async t=>{
 for(const mode of ['missing','disabled','released-during-count','reversed-during-count','valid']){
  const owner='111111',f=fixture(t,null,owner),commercial=commercialFixtureForAgent(t,owner,f.clock());
  f.raw.exec(readFileSync(new URL('../evaluation/core-agent-commercial-coordination.sql',import.meta.url),'utf8'));
  const base=f.targets[0],p=base.proposal,coordTarget={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
  const coordinator=createOfflineAgentCommercialCoordinator({app:f.raw,commercial,rehearsal:true,clock:f.clock,tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000}});
  let calls=0;
  const invoke=createBoundedResponsesRehearsal({rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',clock:f.clock,
   countInput:async q=>{
    if(mode==='released-during-count')commercial.exec("INSERT INTO dana_review_meter_outcome SELECT request_id,invoice_id,owner_id,provider,'fixture-release','verified_no_charge',0,held_ms FROM dana_review_meter_hold");
    if(mode==='reversed-during-count')commercial.prepare('INSERT INTO dana_ledger_reversal VALUES(?,?,?,?,?,?)').run('split-term','fixture-refund','refund',73381,f.clock(),0);
    return {verified:true,requestDigest:q.requestDigest,modelId:q.modelId,inputTokens:6};
   },send:async q=>{calls++;return {object:'response',id:requestId,model:'fixture-luna',service_tier:'default',metadata:{bor_dispatch_correlation:q.correlation}};}});
  const {runner}=meteredRunner(f,{invoke,responseProject:'proj_fixture',splitCommercial:mode!=='disabled',verifyCommercialHold:createOfflineCommercialHoldVerifier(commercial,{rehearsal:true,clock:f.clock})});
  await f.reserve();
  if(mode!=='missing')assert.equal(coordinator.reserve(f.auth,coordTarget).status,'hold_confirmed');
  if(['missing','disabled'].includes(mode)){await assert.rejects(runner.start(f.auth,base),/agent_commercial_hold_required/);assert.equal(calls,0);continue;}
  await runner.start(f.auth,base);
  assert.equal((await runner.executeExternal(f.auth,externalTarget(base))).status,mode==='valid'?'dispatch_acceptance_recorded':'dispatch_outcome_unknown');
  assert.equal(calls,mode==='valid'?1:0);
 }
});

test('QA immutable binding guard preserves reserve/retry state and rolls back conflicting writes',async t=>{
 const f=fixture(t);
 const result=await f.reserve();
 assert.equal(result.status,'reserved');
 const before={usage:f.usage(),claims:f.claims(),bindings:f.bindings()};
 await assert.rejects(f.reserve());
 assert.deepEqual({usage:f.usage(),claims:f.claims(),bindings:f.bindings()},before);
 const row=before.bindings[0];
 for(const mode of ['', ' OR IGNORE', ' OR REPLACE']){
  assert.throws(()=>{
   f.raw.exec('BEGIN IMMEDIATE');
   try{
    f.raw.exec('UPDATE daily_usage SET units=units+1');
    f.raw.prepare('INSERT'+mode+' INTO core_agent_budget_bindings(operation_key,user_id,workspace_id,task_id,approval_id,proposal_digest,input_bound,output_bound) VALUES(?,?,?,?,?,?,?,?)').run(row.operation_key,row.user_id,row.workspace_id,row.task_id,row.approval_id,row.proposal_digest,row.input_bound,row.output_bound);
    f.raw.exec('COMMIT');
   }catch(e){f.raw.exec('ROLLBACK');throw e;}
  },/agent_budget_binding_immutable/);
  assert.deepEqual({usage:f.usage(),claims:f.claims(),bindings:f.bindings()},before);
 }
 assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('server OpenAI adapter composes with existing Core claim, pinned evidence and settlement lifecycle',async t=>{
 const f=fixture(t),calls=[];let correlation;
 const mockFetch=async(url,init)=>{
  calls.push(init.method+' '+url);
  if(url.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:2});
  if(init.method==='POST'){
   const body=JSON.parse(init.body);correlation=body.metadata.bor_dispatch_correlation;
   assert.equal(body.input[0].content[0].text,'write-marker');
   assert.equal(body.max_output_tokens,4);
   assert.deepEqual(body.tools,[]);
  }
  return Response.json({object:'response',id:requestId,model:'fixture-luna',service_tier:'default',status:'completed',metadata:{bor_dispatch_correlation:correlation},tools:[],output:[{type:'message'}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 };
 const adapter=createCoreOpenAIAgentAdapter({
  BOR_OPENAI_AGENTS_API_KEY:'fixture-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',
  BOR_OPENAI_BOUNDED_RESPONSES_MODEL:'fixture-luna',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true'
 },{action,adapterId:'fixture-adapter',clock:f.clock,fetchImpl:mockFetch,
  authorizeCount:async b=>b.scope.userId===scope.userId,
  authorizeRead:async b=>b.scope.userId===scope.userId,
  readPin:async b=>f.raw.prepare('SELECT project_ref AS projectRef,model_id AS modelId,response_id AS responseId,correlation,request_digest AS requestDigest,acceptance_digest AS acceptanceDigest FROM core_agent_response_pins WHERE user_id=? AND workspace_id=? AND task_id=? AND run_id=?').get(b.scope.userId,b.scope.workspaceId,b.scope.taskId,b.runId)
 });
 const verifyUsage=createSyntheticPinnedResponsesUsage(f.d1,{rehearsal:true,projectRef:'proj_fixture',modelId:'fixture-luna',rateVersion:'fixture-v1',fetchImpl:mockFetch});
 const {runner,target}=await meteredEvidence(f,{invoke:adapter.invoke,verifyEffect:adapter.verify,responseProject:adapter.responseProject,verifyUsage});
 assert.equal(f.raw.prepare('SELECT count(*) n FROM core_agent_response_pins').get().n,1);
 assert.equal((await runner.finishVerified(f.auth,target)).actualMicroUsd,3);
 assert.equal(f.journal.read(scope).status,'succeeded');
 assert.equal(settlements(f).length,1);
 assert.equal(calls.filter(x=>x==='POST https://api.openai.com/v1/responses').length,1);
 assert.equal(calls.filter(x=>x.startsWith('GET ')).length,2);
});
