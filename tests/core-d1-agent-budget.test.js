import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore,agentApprovalSnapshotDigest} from '../evaluation/core-approval.js';
import {createD1AgentBudget,agentBudgetOperationKey} from '../evaluation/core-d1-agent-budget.js';
import {createD1AgentRun} from '../evaluation/core-d1-agent-run.js';
import {createCoreRegistry} from '../src/core/registry.js';
const scope={userId:'u1',workspaceId:'w1',taskId:'t1'},hash='d'.repeat(64);
const action='agent.external.fixture_write';
const counter='provider:openai:backup:text:global:micro-usd';
const budgetEnv={USAGE_SALT:'synthetic-only',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',
 BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.0001',BOR_LUNA_TEXT_POOL_USER:'0.0001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',
 BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.00002',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.00004'};
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2'); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);");
 for(const name of ['migrations/0002_daily_usage.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-agent-budget-bindings.sql'])
  raw.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
 raw.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash,'u1',4102444800);
 raw.exec("INSERT INTO core_workspaces VALUES('w1','u1','One',1); INSERT INTO core_tasks VALUES('t1','u1','w1','r1',1),('t2','u1','w1','r2',1);");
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
  proposal.admissionRef=agentBudgetOperationKey(proposal);
  createAgentApprovalStore(raw).recordVerifiedApproval(proposal,approvalId,now-1000,now+300000);
  return {workspaceId:s.workspaceId,taskId,approvalId,proposal,eventId:'start1'};
 });
 const statement=(sql,args=[])=>({sql,args,bind:(...a)=>statement(sql,a)});
 const d1={prepare:sql=>statement(sql),async batch(list){
  await Promise.resolve();
  if(hook&&list.some(s=>/^\s*(INSERT|UPDATE|WITH requested|WITH current_proof)/.test(s.sql))){const fn=hook;hook=null;fn();}
  raw.exec('BEGIN IMMEDIATE');
  try{
   const out=list.map(s=>({results:/\?1\b/.test(s.sql)?raw.prepare(s.sql).all(Object.fromEntries(s.args.map((v,i)=>['?'+(i+1),v]))):raw.prepare(s.sql).all(...s.args)}));
   raw.exec('COMMIT');return out;
  }catch(e){raw.exec('ROLLBACK');throw e;}
 }};
 const auth={session:{id:'u1'},sessionHash:hash};
 const service=(extra={})=>createD1AgentBudget(d1,{registry,authorize:()=>allowed,quote:()=>({verified:true,standardTextOnly:true,provider:'openai',modelId:'fixture-luna',inputBound,outputBound}),
  clock:()=>now,budgetEnv,lunaModelId:'fixture-luna',rateVersion:'fixture-v1',rates:[1000000n,1000000n],...extra});
 const reserve=(target=targets[0],extra={})=>service(extra).reserve(auth,target);
 const usage=()=>raw.prepare('SELECT day,subject,units FROM daily_usage ORDER BY day,subject').all();
 const claims=()=>raw.prepare('SELECT * FROM core_task_budget_reservations').all();
 const bindings=()=>raw.prepare('SELECT * FROM core_agent_budget_bindings').all();
 return {raw,d1,journal,registry,auth,targets,reserve,service,usage,claims,bindings,deny:()=>allowed=false,setBounds:(i,o)=>{inputBound=i;outputBound=o;},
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
