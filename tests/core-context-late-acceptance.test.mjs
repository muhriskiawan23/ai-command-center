import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createLocalBudgetRecovery} from '../evaluation/core-local-budget-recovery.js';
import {createContextLateAcceptance} from '../evaluation/core-context-late-acceptance.js';
import {createTaskBudgetPricing} from '../evaluation/core-task-budget-pricing.js';
import {enforceDailyLimits} from '../src/daily-limits.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const h='a'.repeat(64),global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user',scope={userId:'u1',workspaceId:'w1',taskId:'t1'},session={id:'u1'};
function fixture(t,{stage='running',attempt=true,billingEnabled=true,rateVersion='rate',rates=[1000000n,1000000n],reservationDay='2026-12-06'}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');");
 for(const path of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-local-openai-dispatch.sql','evaluation/core-model-context.sql'])db.exec(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
 db.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1),('w2','u2','Two',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u2','w2','r2',1);");
 const op='task-budget:'+hash(['core-budget-operation-v1','u1','w1','t1','chat',0]),binding=hash(['core-budget-intent-v1',op,'chat.answer',reservationDay,'openai','fixture-luna',10]);
 const pricingDigest=createTaskBudgetPricing({rateVersion:'rate',rates:[1000000n,1000000n]}).digest(binding);
 const counters=[global,pool,pool+':account:'+hash([reservationDay,'user:u1','fixture'])],nonce='12345678-1234-4234-8234-123456789abc',marker=global+':receipt:v2:'+nonce+':'+hash(['provider-reservation-v2',reservationDay,counters,10,nonce]);
 const plan=JSON.stringify([{id:'chat',capability:'chat',action:'chat.answer',dependsOn:[]}]);
 db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run('u1','w1','t1',plan,1);
 db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1','t1',1,'start',JSON.stringify({taskId:'t1',expectedRevision:0,type:'start',stepId:'chat',runId:'run1',admissionRef:op}));
 db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('u1','w1','t1','chat',0,op,binding,reservationDay,'openai','fixture-luna',10,marker,'rate',pricingDigest);
 db.prepare('INSERT INTO core_local_openai_dispatches VALUES(?,?,?,?,?,?,?,?,?,?)').run(op,'run1',binding,pricingDigest,'fixture-luna','project','c'.repeat(64),6,4,null);
 const c=db.prepare('SELECT * FROM core_task_budget_reservations').get(),head=db.prepare('SELECT plan_json,revision FROM core_task_journals').get(),events=db.prepare('SELECT revision,event_id,event_json FROM core_task_events').all();
 const b={version:1,purpose:'model_context',scope,artifact:{artifactId:'a1',version:1,digest:h},stepId:'chat',action:'chat.answer',revision:1,runId:'run1',operationKey:op,provider:'openai',modelId:'fixture-luna',projectRef:'project',correlation:'c'.repeat(64),inputBound:6,outputBound:4,dispatchBindingDigest:binding,pricingDigest,reservationDigest:hash(c),targetHistory:hash(['context-history-v1',head,events]),producerHistory:h};
 const digest=hash(b),prepared=hash(['context-prepared-v1','g1',digest,100,200]),requestDigest='d'.repeat(64);
 db.prepare('INSERT INTO core_model_context_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('g1','u1','w1','t1',op,JSON.stringify(b),digest,100,200,null,prepared);
 db.prepare('INSERT INTO core_model_context_dispatch_checks VALUES(?,?,?,?,?,?,?,?)').run(op,'g1',prepared,requestDigest,4,4,10,110);
 if(attempt)db.prepare('INSERT INTO core_model_context_dispatch_attempts VALUES(?,?,?,?)').run(op,requestDigest,'attempt1',120);
 let revision=1;
 const append=e=>{db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('u1','w1','t1',revision+1,'e'+(revision+1),JSON.stringify({taskId:'t1',expectedRevision:revision,...e}));revision++;db.prepare('UPDATE core_task_journals SET revision=?').run(revision);};
 if(['stopping','cancelled-uncertain'].includes(stage))append({type:'cancel_requested'});
 if(['uncertain','cancelled-uncertain','succeeded'].includes(stage)){
  const outcome=stage==='succeeded'?'succeeded':'uncertain';append({type:'finish',stepId:'chat',runId:'run1',receiptRef:'completion:'+h,outcome});
  db.prepare('INSERT INTO core_task_budget_completions VALUES(?,?,?,?,?)').run(op,'run1',revision,outcome,h);
 }
 for(const key of [...counters,marker])db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(reservationDay,key,10,1);
 const target={workspaceId:'w1',taskId:'t1',grantId:'g1',expectedRevision:revision};
 let calls=0,authenticated=true,hook=()=>{},patch={},billingCalls=0,billingHook=()=>{},billingPatch={},providerPatch={},providerHook=()=>{},providerCalls=0;
 const service=createContextLateAcceptance(db,{projectRef:'project',usageSalt:'fixture',authenticate:s=>authenticated&&s.userId==='u1',...(billingEnabled?{billing:{rateVersion,rates,readResponse:async q=>{providerCalls++;assert.deepEqual(q,{projectRef:'project',responseId:'resp_existing'});await providerHook();return {object:'response',id:q.responseId,model:'fixture-luna',status:billingPatch.providerStatus??'cancelled',metadata:{bor_dispatch_correlation:'c'.repeat(64),bor_context_digest:prepared},usage:{input_tokens:4,output_tokens:2,total_tokens:6},...providerPatch};},readFinalBilling:async q=>{billingCalls++;assert.ok(Object.isFrozen(q));assert.deepEqual(q,{projectRef:'project',modelId:'fixture-luna',responseId:'resp_existing',correlation:'c'.repeat(64),contextDigest:prepared,requestDigest,attemptId:'attempt1',operationKey:op,pricingDigest,rateVersion:'rate'});await billingHook();return {...q,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'cancelled',actualMicroUsd:6,inputTokens:4,outputTokens:2,totalTokens:6,evidenceRef:'fixture-billing',...billingPatch};}}}:{}),readAcceptance:async q=>{calls++;assert.ok(Object.isFrozen(q));assert.deepEqual(q,{projectRef:'project',modelId:'fixture-luna',correlation:'c'.repeat(64),contextDigest:prepared,requestDigest,attemptId:'attempt1'});await hook();return {verified:true,matches:1,object:'response',id:'resp_existing',...q,output:'private fixture',...patch};}});
 const run=(override={},actor=session)=>service.recover(actor,{...target,...override});
 const response=()=>db.prepare('SELECT response_id FROM core_local_openai_dispatches WHERE operation_key=?').get(op)?.response_id;
 const snapshot=()=>['daily_usage','core_task_events','core_task_budget_completions','core_task_budget_settlements','core_task_budget_cancellation_releases','core_model_context_grants','core_model_context_dispatch_checks','core_model_context_dispatch_attempts','core_model_context_usage'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1').all());
 return {db,run,response,snapshot,append,op,prepared,requestDigest,reconcile:(override={},actor=session)=>service.reconcileTerminalBilling(actor,{...target,...override}),billingCalls:()=>billingCalls,providerCalls:()=>providerCalls,setProviderPatch:x=>providerPatch=x,setProviderHook:x=>providerHook=x,setBillingHook:x=>billingHook=x,setBillingPatch:x=>billingPatch=x,calls:()=>calls,setHook:f=>hook=f,setAuth:x=>authenticated=x,setPatch:x=>patch=x};
}
const unavailable={status:'evidence_unavailable',authorization:'not_granted',retryAllowed:false};
const recovered={status:'acceptance_recovered',authorization:'not_granted',retryAllowed:false};
for(const stage of ['running','stopping','uncertain','cancelled-uncertain'])test('recovers acceptance for '+stage+' without changing lifecycle or counters',async t=>{
 const f=fixture(t,{stage}),before=f.snapshot();assert.deepEqual(await f.run(),recovered);assert.equal(f.response(),'resp_existing');assert.deepEqual(f.snapshot(),before);assert.deepEqual(await f.run(),{...recovered,status:'acceptance_already_recorded'});assert.equal(f.calls(),1);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('revocation after attempt preserves recovery of historical acceptance',async t=>{const f=fixture(t);f.db.exec('UPDATE core_model_context_grants SET revoked_at=201');const before=f.snapshot();assert.deepEqual(await f.run(),recovered);assert.deepEqual(f.snapshot(),before);});
test('missing attempt, succeeded state and invalid revision do not invoke lookup',async t=>{for(const options of [{attempt:false},{stage:'succeeded'}]){const f=fixture(t,options);assert.deepEqual(await f.run(),unavailable);assert.equal(f.calls(),0);}const f=fixture(t);assert.deepEqual(await f.run({expectedRevision:2}),unavailable);assert.equal(f.calls(),0);});
test('wrong actor, workspace, grant and missing authentication deny lookup',async t=>{const f=fixture(t);assert.deepEqual(await f.run({}, {id:'u2'}),unavailable);for(const patch of [{workspaceId:'w2'},{grantId:'g2'},{taskId:'t2'}])assert.deepEqual(await f.run(patch),unavailable);f.setAuth(false);assert.deepEqual(await f.run(),unavailable);assert.equal(f.calls(),0);});
for(const patch of [{verified:false},{matches:0},{matches:2},{id:'../response'},{projectRef:'other'},{modelId:'other'},{correlation:h},{contextDigest:h},{requestDigest:h},{attemptId:'other'},{object:'chat.completion'}])test('mismatched lookup is not accepted: '+Object.keys(patch)[0]+'='+Object.values(patch)[0],async t=>{const f=fixture(t),before=f.snapshot();f.setPatch(patch);assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);assert.deepEqual(f.snapshot(),before);});
for(const [label,sql] of [['history',"UPDATE core_task_events SET event_id='drift'"],['dispatch',"UPDATE core_local_openai_dispatches SET input_bound=5"],['readiness',"UPDATE core_model_context_dispatch_checks SET upper_micro_usd=9"],['attempt',"UPDATE core_model_context_dispatch_attempts SET attempt_id='changed'"],['revocation','UPDATE core_model_context_grants SET revoked_at=201']])test('async '+label+' drift prevents acceptance',async t=>{const f=fixture(t);f.setHook(()=>f.db.exec(sql));assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);});
test('cancellation during lookup invalidates snapshot but later read-only recovery is allowed',async t=>{const f=fixture(t);f.setHook(()=>f.append({type:'cancel_requested'}));assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);f.setHook(()=>{});assert.deepEqual(await f.run({expectedRevision:2}),recovered);assert.equal(f.calls(),2);});
test('session revoked during lookup blocks acceptance',async t=>{const f=fixture(t);f.setHook(()=>f.setAuth(false));assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);});
test('lookup failure retains claim, counters, and permits no dispatch retry',async t=>{const f=fixture(t),before=f.snapshot();f.setHook(()=>{throw Error('fixture unavailable');});assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);assert.deepEqual(f.snapshot(),before);});
test('concurrent recovery persists acceptance at most once',async t=>{const f=fixture(t);const results=await Promise.all([f.run(),f.run()]);assert.equal(results.filter(r=>r.status==='acceptance_recovered').length,1);assert.equal(f.response(),'resp_existing');assert.equal(f.calls(),2);});
test('trigger-time proof mutation rolls back acceptance',async t=>{const f=fixture(t),before=f.snapshot();f.db.exec("CREATE TRIGGER mutate AFTER UPDATE OF response_id ON core_local_openai_dispatches BEGIN UPDATE core_model_context_dispatch_attempts SET attempt_id='changed'; END;");assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);assert.deepEqual(f.snapshot(),before);});
test('grant revoked before the claimed attempt is inconsistent',async t=>{const f=fixture(t);f.db.exec('UPDATE core_model_context_grants SET revoked_at=119');assert.deepEqual(await f.run(),unavailable);assert.equal(f.calls(),0);});
test('caller-supplied response identity is ignored',async t=>{const f=fixture(t);assert.deepEqual(await f.run({responseId:'resp_attacker',projectRef:'other'}),recovered);assert.equal(f.response(),'resp_existing');});
test('existing usage settlement or release prevents late acceptance mutation',async t=>{for(const table of ['core_task_budget_settlements','core_task_budget_cancellation_releases']){const f=fixture(t);if(table.endsWith('settlements'))f.db.prepare('INSERT INTO core_task_budget_settlements VALUES(?,?,?,?)').run(f.op,h,6,h);else f.db.prepare('INSERT INTO core_task_budget_cancellation_releases VALUES(?,?,?)').run(f.op,1,h);assert.deepEqual(await f.run(),unavailable);assert.equal(f.calls(),0);}});
test('missing held marker denies lookup',async t=>{const f=fixture(t);f.db.exec("DELETE FROM daily_usage WHERE subject LIKE '%:receipt:v2:%'");assert.deepEqual(await f.run(),unavailable);assert.equal(f.calls(),0);});
test('counter drift during lookup invalidates observation',async t=>{const f=fixture(t);f.setHook(()=>f.db.exec("UPDATE daily_usage SET units=units+1 WHERE subject='"+global+"'"));assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);});
test('acceptance trigger cannot release held budget',async t=>{const f=fixture(t),before=f.snapshot();f.db.exec("CREATE TRIGGER drop_hold AFTER UPDATE OF response_id ON core_local_openai_dispatches BEGIN UPDATE daily_usage SET units=0 WHERE subject LIKE '%:receipt:v2:%'; END;");assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);assert.deepEqual(f.snapshot(),before);});
test('previously settled provider response cannot be attached to an unresolved attempt',async t=>{const f=fixture(t);f.db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(hash(['openai','resp_existing']),'2026-12-05');assert.deepEqual(await f.run(),unavailable);assert.equal(f.response(),null);});

const noBilling={status:'billing_evidence_unavailable',authorization:'not_granted',retryAllowed:false};
const reconciled={status:'terminal_billing_reconciled',authorization:'not_granted',retryAllowed:false,actualMicroUsd:6,releasedMicroUsd:4,taskStatus:'reconciliation_required'};
async function unresolved(t,options={}){const f=fixture(t,{stage:'uncertain',...options});assert.deepEqual(await f.run(),recovered);return f;}
const guard=f=>f.db.prepare('SELECT * FROM core_task_budget_response_guard').all().map(row=>({...row}));
for(const providerStatus of ['completed','cancelled','failed','incomplete'])test('final '+providerStatus+' billing settles only the financial hold, never task success',async t=>{
 const f=await unresolved(t),before=f.snapshot();f.setBillingPatch({providerStatus});assert.deepEqual(await f.reconcile(),reconciled);const after=f.snapshot();assert.deepEqual(after[0].map(x=>x.units).sort((a,b)=>a-b),[0,6,6,6]);assert.deepEqual(after[1],before[1]);assert.deepEqual(after[2],before[2]);assert.deepEqual(after.slice(4),before.slice(4));assert.equal(after[3].length,1);assert.equal(after[3][0].actual_micro_usd,6);assert.deepEqual(guard(f),[{provider_request_digest:hash(['openai','resp_existing']),reservation_day:'2026-12-06'}]);assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),1);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('final billing works after cancel then uncertain completion and revoked disclosure consent',async t=>{const f=await unresolved(t,{stage:'cancelled-uncertain'});f.db.exec('UPDATE core_model_context_grants SET revoked_at=201');assert.deepEqual(await f.reconcile(),reconciled);});
test('no final billing config, unknown acceptance, non-uncertain state or wrong pricing denies lookup',async t=>{for(const options of [{billingEnabled:false},{stage:'running'},{stage:'stopping'},{rateVersion:'other'},{rates:[2000000n,1000000n]}]){const f=await unresolved(t,options);const before=f.snapshot();assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),0);assert.deepEqual(f.snapshot(),before);}const f=fixture(t,{stage:'uncertain'});assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),0);});
for(const patch of [{verified:false},{final:false},{allIn:false},{standardTextOnly:false},{providerStatus:'in_progress'},{actualMicroUsd:0},{actualMicroUsd:7},{inputTokens:7,totalTokens:9},{outputTokens:5,totalTokens:9},{totalTokens:5},{responseId:'resp_other'},{attemptId:'other'},{pricingDigest:h},{evidenceRef:''},{inputTokens:NaN},{actualMicroUsd:'6'}])test('billing proof mismatch retains entire hold: '+Object.keys(patch)[0]+'='+Object.values(patch)[0],async t=>{const f=await unresolved(t),before=f.snapshot();f.setBillingPatch(patch);assert.deepEqual(await f.reconcile(),noBilling);assert.deepEqual(f.snapshot(),before);assert.deepEqual(guard(f),[]);});
test('billing proof is owner and revision scoped before retrieval',async t=>{const f=await unresolved(t);assert.deepEqual(await f.reconcile({}, {id:'u2'}),noBilling);assert.deepEqual(await f.reconcile({expectedRevision:1}),noBilling);assert.deepEqual(await f.reconcile({grantId:'other'}),noBilling);assert.equal(f.billingCalls(),0);});
for(const [label,sql] of [['history',"UPDATE core_task_events SET event_id='drift' WHERE revision=2"],['hold',"UPDATE daily_usage SET units=11 WHERE subject='"+global+"'"],['completion',"UPDATE core_task_budget_completions SET evidence_digest='"+'b'.repeat(64)+"'"],['attempt',"UPDATE core_model_context_dispatch_attempts SET attempt_id='changed'"]])test('billing retrieval rejects '+label+' drift',async t=>{const f=await unresolved(t);f.setBillingHook(()=>f.db.exec(sql));assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_budget_settlements').get().n,0);assert.deepEqual(guard(f),[]);});
test('session invalidated during billing retrieval leaves hold untouched',async t=>{const f=await unresolved(t),before=f.snapshot();f.setBillingHook(()=>f.setAuth(false));assert.deepEqual(await f.reconcile(),noBilling);assert.deepEqual(f.snapshot(),before);});
for(const [label,sql] of [['settlement insert',"CREATE TRIGGER fixture_fail BEFORE INSERT ON core_task_budget_settlements BEGIN SELECT RAISE(ABORT,'fixture'); END;"],['counter mutation',"CREATE TRIGGER fixture_fail AFTER INSERT ON core_task_budget_settlements BEGIN UPDATE daily_usage SET units=units+1 WHERE subject='"+global+"'; END;"],['completion mutation',"CREATE TRIGGER fixture_fail AFTER INSERT ON core_task_budget_settlements BEGIN UPDATE core_task_budget_completions SET evidence_digest='"+'b'.repeat(64)+"'; END;"]])test('transaction rollback on '+label,async t=>{const f=await unresolved(t),before=f.snapshot();f.db.exec(sql);assert.deepEqual(await f.reconcile(),noBilling);assert.deepEqual(f.snapshot(),before);assert.deepEqual(guard(f),[]);});
test('two concurrent billing lookups settle at most once',async t=>{const f=await unresolved(t);const r=await Promise.all([f.reconcile(),f.reconcile()]);assert.equal(r.filter(x=>x.status==='terminal_billing_reconciled').length,1);assert.equal(guard(f).length,1);assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_budget_settlements').get().n,1);});
test('existing response replay guard prevents billing lookup',async t=>{const f=await unresolved(t);f.db.prepare('INSERT INTO core_task_budget_response_guard VALUES(?,?)').run(hash(['openai','resp_existing']),'2026-12-05');const before=f.snapshot();assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),0);assert.deepEqual(f.snapshot(),before);});

for(const [label,patch] of [['missing metering',{usage:null}],['wrong context',{metadata:{bor_context_digest:h,bor_dispatch_correlation:'c'.repeat(64)}}],['wrong correlation',{metadata:{bor_dispatch_correlation:h}}],['wrong model',{model:'other'}],['wrong response',{id:'resp_other'}],['active status',{status:'in_progress'}]])test('provider evidence '+label+' prevents final billing lookup',async t=>{const f=await unresolved(t),before=f.snapshot();f.setProviderPatch(patch);assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.providerCalls(),1);assert.equal(f.billingCalls(),0);assert.deepEqual(f.snapshot(),before);});
test('final billing and provider token counts must agree even if both are individually valid',async t=>{const f=await unresolved(t),before=f.snapshot();f.setBillingPatch({inputTokens:3,totalTokens:5,actualMicroUsd:5});assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),1);assert.deepEqual(f.snapshot(),before);});
test('final billing and provider terminal status must agree',async t=>{const f=await unresolved(t),before=f.snapshot();f.setProviderPatch({status:'completed'});assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),1);assert.deepEqual(f.snapshot(),before);});
test('receipt drift during provider retrieval blocks the billing verifier',async t=>{const f=await unresolved(t);f.setProviderHook(()=>f.db.exec("UPDATE core_local_openai_dispatches SET response_id='resp_other'"));assert.deepEqual(await f.reconcile(),noBilling);assert.equal(f.billingCalls(),0);assert.deepEqual(guard(f),[]);});

const recoveryTarget = expectedRevision => ({workspaceId:'w1',taskId:'t1',expectedRevision});
const recordedBudget = revision => ({taskId:'t1',revision,status:'reconciliation_required',budget:'settled',
 authorization:'not_granted',billingEvidence:'local_metadata_reconstructed',retryAllowed:false});
for (const [stage,revision] of [['uncertain',2],['cancelled-uncertain',3]]) {
 test('generic recovery reports recorded terminal settlement without resolving '+stage,async t=>{
  const f=await unresolved(t,{stage});let lookups=0;
  const recovery=createLocalBudgetRecovery(f.db,{usageSalt:'fixture',providerEvidence:{inspect:async()=>{lookups++;throw Error('must not inspect settled attempt');}}});
  const target=recoveryTarget(revision);
  assert.equal(recovery.inspect(session,target).budget,'held');
  assert.deepEqual(await f.reconcile(),reconciled);
  const before=f.snapshot();
  assert.deepEqual(recovery.inspect(session,target),recordedBudget(revision));
  assert.deepEqual(await recovery.inspectStoppingProvider(session,target),recordedBudget(revision));
  assert.throws(()=>recovery.releaseCancelled(session,target),/cancellation_release_unavailable/);
  assert.deepEqual(f.snapshot(),before);assert.equal(lookups,0);
  assert.throws(()=>recovery.inspect(session,recoveryTarget(revision-1)),/stale_revision/);
  assert.throws(()=>recovery.inspect({id:'u2'},target),/journal_not_found/);
 });
}
for (const [label,sql] of [
 ['response identity',"UPDATE core_local_openai_dispatches SET response_id='resp_other'"],
 ['grant digest',"UPDATE core_model_context_grants SET binding_digest='"+'b'.repeat(64)+"'"],
 ['request digest',"UPDATE core_model_context_dispatch_attempts SET request_digest='"+'b'.repeat(64)+"'"],
 ['start history',"UPDATE core_task_events SET event_id='changed' WHERE revision=1"],
 ['guard',"DELETE FROM core_task_budget_response_guard"],
 ['hold marker',"UPDATE daily_usage SET units=1 WHERE subject LIKE '%:receipt:v2:%'"],
 ['context usage',"INSERT INTO core_model_context_usage SELECT operation_key,'resp_existing','"+'b'.repeat(64)+"',4,2,6 FROM core_model_context_dispatch_attempts"]
]) test('generic recovery fails closed on recorded settlement '+label,async t=>{
 const f=await unresolved(t);assert.deepEqual(await f.reconcile(),reconciled);
 // Simulate privileged schema bypass only for the downstream corruption check.
 if(label==='guard')f.db.exec('DROP TRIGGER core_terminal_guard_delete');
 f.db.exec(sql);
 const before=f.snapshot();const recovery=createLocalBudgetRecovery(f.db,{usageSalt:'fixture'});
 assert.deepEqual(recovery.inspect(session,recoveryTarget(2)),{taskId:'t1',revision:2,status:'reconciliation_required',budget:'unverified',authorization:'not_granted'});
 assert.deepEqual(f.snapshot(),before);
});

const savedBillingProof=f=>f.db.prepare('SELECT proof_json FROM core_terminal_billing_proofs WHERE operation_key=?').get(f.op)?.proof_json;
test('terminal billing persists only reconstructable metadata and no provider output',async t=>{
 const f=await unresolved(t);f.setBillingPatch({output:'private raw output',prompt:'private raw prompt'});assert.deepEqual(await f.reconcile(),reconciled);
 const raw=savedBillingProof(f),p=JSON.parse(raw);assert.equal(p.version,1);assert.equal(p.inputRate,'1000000');assert.equal(p.outputRate,'1000000');assert.equal(p.observed.actualMicroUsd,6);assert.equal(raw.includes('private'),false);
 assert.deepEqual(createLocalBudgetRecovery(f.db,{usageSalt:'fixture'}).inspect(session,recoveryTarget(2)),recordedBudget(2));
});
for(const [label,sql] of [
 ['deleted proof',"DELETE FROM core_terminal_billing_proofs"],
 ['altered proof',"UPDATE core_terminal_billing_proofs SET proof_json='{}'"],
 ['altered settlement digest',"UPDATE core_task_budget_settlements SET evidence_digest='"+'b'.repeat(64)+"'"]
])test('recovery refuses '+label,async t=>{
 const f=await unresolved(t);assert.deepEqual(await f.reconcile(),reconciled);
 // Deliberate privileged tampering in a disposable local fixture; ordinary writes are fenced.
 const trigger={'deleted proof':'core_terminal_proof_delete','altered proof':'core_terminal_proof_update','altered settlement digest':'core_terminal_settlement_update'}[label];
 f.db.exec('DROP TRIGGER '+trigger);f.db.exec(sql);
 const before=f.snapshot(),proof=savedBillingProof(f);
 assert.equal(createLocalBudgetRecovery(f.db,{usageSalt:'fixture'}).inspect(session,recoveryTarget(2)).budget,'unverified');
 assert.deepEqual(f.snapshot(),before);assert.equal(savedBillingProof(f),proof);
});
for(const [label,sql] of [
 ['insert failure',"CREATE TRIGGER fail_proof BEFORE INSERT ON core_terminal_billing_proofs BEGIN SELECT RAISE(ABORT,'fixture'); END;"],
 ['proof mutation',"CREATE TRIGGER fail_proof AFTER INSERT ON core_terminal_billing_proofs BEGIN UPDATE core_terminal_billing_proofs SET proof_json='{}'; END;"]
])test('billing rolls back atomically on '+label,async t=>{
 const f=await unresolved(t),before=f.snapshot();f.db.exec(sql);
 assert.deepEqual(await f.reconcile(),noBilling);assert.equal(savedBillingProof(f),undefined);assert.deepEqual(f.snapshot(),before);assert.deepEqual(guard(f),[]);
});
test('final charge above recorded readiness ceiling retains entire hold',async t=>{
 const f=await unresolved(t);f.db.exec('UPDATE core_model_context_dispatch_checks SET upper_micro_usd=5');
 const before=f.snapshot();assert.deepEqual(await f.reconcile(),noBilling);assert.equal(savedBillingProof(f),undefined);assert.deepEqual(f.snapshot(),before);assert.deepEqual(guard(f),[]);
});

// Actual daily quota path + original recovery adapters on synthetic SQLite.
const historicDay='2000-01-01';
function cleanupShim(db,{probeFailure=false,probeInvalid=false,writeFailure=false}={}){
 const calls=[];
 const env={DB:{prepare(sql){return {bind(...args){return {
  async first(){calls.push(sql);if(sql.includes('sqlite_schema')){if(probeFailure)throw Error('fixture probe');if(probeInvalid)return {};}
   return db.prepare(sql).get(...args)??null;},
  async run(){calls.push(sql);if(writeFailure&&sql.startsWith('DELETE FROM daily_usage'))throw Error('fixture cleanup');const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:r.changes}};}
 };}};}}};
 const run=()=>enforceDailyLimits(env,new Request('https://fixture.invalid/'),{id:'u2'},1);
 return {run,calls};
}
const historicalRows=(db,day=historicDay)=>db.prepare('SELECT subject,units FROM daily_usage WHERE day=? ORDER BY subject').all(day);
const seedUsage=(db,subject,day=historicDay,units=1)=>db.prepare('INSERT INTO daily_usage VALUES(?,?,?,?)').run(day,subject,units,1);
test('daily cleanup preserves historical hold and actual adapter can settle afterwards',async t=>{
 const f=await unresolved(t,{reservationDay:historicDay}),before=historicalRows(f.db);
 seedUsage(f.db,'user:unrelated');seedUsage(f.db,global+':receipt:v2:unrelated');seedUsage(f.db,'provider:unrelated');
 const recovery=createLocalBudgetRecovery(f.db,{usageSalt:'fixture'});
 assert.equal(recovery.inspect(session,recoveryTarget(2)).budget,'held');
 const shim=cleanupShim(f.db);assert.equal((await shim.run()).ok,true);
 assert.deepEqual(historicalRows(f.db),before);assert.equal(shim.calls.filter(x=>x.startsWith('DELETE FROM daily_usage')).length,1);
 assert.equal(recovery.inspect(session,recoveryTarget(2)).budget,'held');
 assert.deepEqual(await f.reconcile(),reconciled);assert.deepEqual(recovery.inspect(session,recoveryTarget(2)),recordedBudget(2));
});
test('daily cleanup preserves already settled historical reconstruction and replay evidence',async t=>{
 const f=await unresolved(t,{reservationDay:historicDay});assert.deepEqual(await f.reconcile(),reconciled);
 const before=historicalRows(f.db),g=guard(f),p=savedBillingProof(f);
 seedUsage(f.db,'guest:unrelated');assert.equal((await cleanupShim(f.db).run()).ok,true);
 assert.deepEqual(historicalRows(f.db),before);assert.deepEqual(guard(f),g);assert.equal(savedBillingProof(f),p);
 assert.deepEqual(createLocalBudgetRecovery(f.db,{usageSalt:'fixture'}).inspect(session,recoveryTarget(2)),recordedBudget(2));
});
test('cleanup preserves same-day account namespace conservatively, not other days or namespaces',async t=>{
 const f=fixture(t,{reservationDay:historicDay}),otherAccount=pool+':account:'+h;
 seedUsage(f.db,otherAccount);seedUsage(f.db,otherAccount,'2000-01-02');seedUsage(f.db,global+':pool:guest:account:'+h);
 seedUsage(f.db,'keep-current-day',new Date().toISOString().slice(0,10));
 assert.equal((await cleanupShim(f.db).run()).ok,true);
 assert.ok(historicalRows(f.db).some(x=>x.subject===otherAccount));assert.equal(historicalRows(f.db).length,5);
 assert.deepEqual(historicalRows(f.db,'2000-01-02'),[]);
 assert.ok(historicalRows(f.db,new Date().toISOString().slice(0,10)).some(x=>x.subject==='keep-current-day'));
});
test('cleanup releases no money and historical counters become eligible after task deletion',async t=>{
 const f=await unresolved(t,{reservationDay:historicDay});assert.deepEqual(await f.reconcile(),reconciled);const g=guard(f);
 f.db.exec("DELETE FROM core_tasks WHERE id='t1'");assert.equal(historicalRows(f.db).length,4);
 assert.equal((await cleanupShim(f.db).run()).ok,true);assert.deepEqual(historicalRows(f.db),[]);assert.deepEqual(guard(f),g);
});
test('guarded cleanup bounds deleted rows to 128 per first daily admission',async t=>{
 const f=fixture(t,{reservationDay:historicDay}),before=historicalRows(f.db);
 for(let i=0;i<200;i++)seedUsage(f.db,'legacy:'+String(i).padStart(3,'0'));
 const shim=cleanupShim(f.db);assert.equal((await shim.run()).ok,true);assert.equal(historicalRows(f.db).length,76);
 assert.deepEqual(historicalRows(f.db).filter(x=>!x.subject.startsWith('legacy:')),before);
 assert.equal((await shim.run()).ok,true);assert.equal(historicalRows(f.db).length,76);
 assert.equal(shim.calls.filter(x=>x.startsWith('DELETE FROM daily_usage')).length,1);
});
for(const option of ['probeFailure','probeInvalid','writeFailure'])test('cleanup failure preserves evidence and does not deny normal quota admission: '+option,async t=>{
 const f=fixture(t,{reservationDay:historicDay});seedUsage(f.db,'unrelated');const before=historicalRows(f.db);
 assert.equal((await cleanupShim(f.db,{[option]:true}).run()).ok,true);assert.deepEqual(historicalRows(f.db),before);
});
test('legacy schema without Core keeps normal historical cleanup',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../migrations/0002_daily_usage.sql',import.meta.url),'utf8'));
 seedUsage(db,'user:old');seedUsage(db,pool+':account:'+h);assert.equal((await cleanupShim(db).run()).ok,true);assert.deepEqual(historicalRows(db),[]);
});
