import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {createCoreD1Registry} from "../src/core/dispatcher-d1-registry.js";
import {createCoreD1BudgetPorts} from "../src/core/dispatcher-d1-budget.js";
import {createCoreOperationIdentity} from "../src/core/dispatcher-operation-identity.js";
import {createCoreD1ReadPorts} from "../src/core/dispatcher-d1-read.js";
import {createCoreDispatcher} from "../src/core/dispatcher.js";
const ddl=readFileSync(new URL("../evaluation/core-dispatcher-registry-candidate.sql",import.meta.url),"utf8");
const hash="a".repeat(64),derive=createCoreOperationIdentity({keyVersion:"v1",secret:new Uint8Array(32).fill(7)});
async function fixture(t,{limit=100,steps=["s1"],actual=13}={}){
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');
 CREATE TABLE sessions(user_id TEXT,token_hash TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE TABLE core_workspaces(user_id TEXT,id TEXT,PRIMARY KEY(user_id,id));
 CREATE TABLE core_tasks(user_id TEXT,workspace_id TEXT,id TEXT,PRIMARY KEY(user_id,workspace_id,id));
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_id TEXT,event_json TEXT,PRIMARY KEY(user_id,workspace_id,task_id,revision),UNIQUE(user_id,workspace_id,task_id,event_id));
 INSERT INTO core_workspaces VALUES('u1','w1'),('u2','w2');
 INSERT INTO core_tasks VALUES('u1','w1','t1'),('u1','w1','t2'),('u2','w2','t1');`);
 const plan=JSON.stringify(steps.map((id,i)=>({id,capability:"chat",action:"chat.reply",dependsOn:i?[steps[i-1]]:[]})));
 sql.prepare("INSERT INTO core_task_journals VALUES('u1','w1','t1',?,0)").run(plan);
 sql.prepare("INSERT INTO core_task_journals VALUES('u1','w1','t2',?,0)").run(plan);
 sql.prepare("INSERT INTO sessions VALUES('u1',?,unixepoch()+3600)").run(hash);
 sql.exec(ddl);
 sql.prepare("INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('u1','w1',?)").run(limit);
 let failAfter=null,failBatch=false;
 const db={prepare(query){return {bind(...args){return {
   async first(){return sql.prepare(query).get(...args)??null;},
   async all(){const results=sql.prepare(query).all(...args);
      if(failAfter&&query.includes(failAfter)){failAfter=null;throw Error("lost acknowledgement");}
      return {success:true,results};},
   async run(){sql.prepare(query).run(...args);return {success:true,results:[]};}
 };}};},async batch(stmts){
   sql.exec("BEGIN");let results;
   try{results=[];for(const s of stmts)results.push(await s.all());sql.exec("COMMIT");}
   catch(e){sql.exec("ROLLBACK");throw e;}
   if(failBatch){failBatch=false;throw Error("lost batch acknowledgement");}
   return results;
 }};
 const readPorts=createCoreD1ReadPorts({db,httpRequest:new Request("https://example.test/api/chat",{method:"POST"}),
  resolveSession:async()=>({id:"u1"}),resolveSessionHash:async()=>hash});
 const principal=await readPorts.authenticate(),registry=createCoreD1Registry({db,readPorts,deriveOperationIdentity:derive});
 let verifyCalls=0,receiptOverride=null;
 const verifyReceipt=async input=>{verifyCalls++;return {authoritative:true,...input,
   receiptRef:"receipt:"+input.executionRef,evidenceDigest:"c".repeat(64),outcome:"succeeded",actualCostMicroUsd:actual,...receiptOverride};};
 const budget=createCoreD1BudgetPorts({db,readPorts,registry,deriveOperationIdentity:derive,verifyReceipt});
 async function args(taskId="t1",stepId="s1",maxCostMicroUsd=50,changes={}){
   const task=await readPorts.loadTask({principal,workspaceId:"w1",taskId}),step=task.steps.find(s=>s.id===stepId);
   const a={principal,workspaceId:"w1",task,step,approval:null,admission:{allowed:true,requiresApproval:false,admissionRef:"admit:"+stepId,
    admissionDigest:"d".repeat(64),policyVersion:"p1",provider:"provider",model:"model",pricingVersion:"price1",
    maxCostMicroUsd,expiresAt:Math.floor(Date.now()/1000)+3600},...changes};
   return {...a,operationKey:(await derive(a)).operationKey};
 }
 async function claimed(a){
   const reservation=await budget.reserveBudget(a);
   const intent=await registry.persistDispatchIntent({...a,reservation});
   const claim=await registry.claimDispatch({...a,reservation,intent});
   const executionRef="execution:"+a.task.taskId+":"+a.step.id;
   const observed={authoritative:true,receiptRef:"receipt:"+executionRef,outcome:"succeeded",actualCostMicroUsd:actual};
   return {...a,reservation,intent,claim,executionRef,observed};
 }
 const account=()=>{const x=sql.prepare("SELECT held_micro_usd,spent_micro_usd FROM core_dispatch_budget_accounts").get();return [x.held_micro_usd,x.spent_micro_usd];};
 const count=table=>sql.prepare("SELECT count(*) n FROM "+table).get().n;
 return {sql,db,readPorts,registry,budget,args,claimed,account,count,verifyCalls:()=>verifyCalls,
  override:x=>{receiptOverride=x;},failAfter:x=>{failAfter=x;},failBatch:()=>{failBatch=true;}};
}
test("technical reservation is idempotent, capacity-scoped and does not overspend",async t=>{
 const f=await fixture(t),a=await f.args(),b=await f.args("t2","s1",60);
 const r=await Promise.all([f.budget.reserveBudget(a),f.budget.reserveBudget(a)]);
 assert.deepEqual(r[0],r[1]);assert.equal(r[0].reserved,true);
 assert.deepEqual(f.account(),[50,0]);assert.equal(f.count("core_dispatch_budget_holds"),1);
 assert.deepEqual(await f.budget.reserveBudget(b),{reserved:false});assert.deepEqual(f.account(),[50,0]);
});
test("two independent tasks contend for one account without overspending",async t=>{
 const f=await fixture(t,{limit:70}),a=await f.args(),b=await f.args("t2");
 const r=await Promise.all([f.budget.reserveBudget(a),f.budget.reserveBudget(b)]);
 assert.equal(r.filter(x=>x.reserved).length,1);assert.deepEqual(f.account(),[50,0]);
});
test("hold trigger rolls back the debit if immutable pin fails",async t=>{
 const f=await fixture(t),a=await f.args();
 f.sql.exec("CREATE TRIGGER fail_pin BEFORE UPDATE OF state ON core_dispatch_operations WHEN NEW.state='pinned' BEGIN SELECT RAISE(ABORT,'injected'); END");
 await assert.rejects(f.budget.reserveBudget(a),/injected/);
 assert.deepEqual(f.account(),[0,0]);assert.equal(f.count("core_dispatch_budget_holds"),0);
});
test("settlement verifies a separate receipt, debits exactly once and returns same reference on replay",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args());
 const s=await Promise.all([f.budget.settleBudget(a),f.budget.settleBudget(a)]);
 assert.deepEqual(s[0],s[1]);assert.equal(s[0].receiptRef,a.observed.receiptRef);
 assert.deepEqual(f.account(),[0,13]);assert.equal(f.count("core_dispatch_settlements"),1);assert.ok(f.verifyCalls()>=2);
 f.override({evidenceDigest:"f".repeat(64)});
 await assert.rejects(f.budget.settleBudget(a),/settlement_conflict/);assert.deepEqual(f.account(),[0,13]);
});
test("unverified/cross-bound or over-cap receipt cannot settle",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args());
 for(const x of [{authoritative:false},{claimRef:"wrong"},{operationKey:"wrong"},{actualCostMicroUsd:51},{actualCostMicroUsd:-1}]){
  f.override(x);await assert.rejects(f.budget.settleBudget(a),/unverified_or_over_cap/);
 }
 assert.deepEqual(f.account(),[50,0]);assert.equal(f.count("core_dispatch_settlements"),0);
});
test("settlement account write failure rolls back receipt and hold",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args());
 f.sql.exec("CREATE TRIGGER fail_settle BEFORE UPDATE OF spent_micro_usd ON core_dispatch_budget_accounts BEGIN SELECT RAISE(ABORT,'injected'); END");
 await assert.rejects(f.budget.settleBudget(a),/injected/);
 assert.deepEqual(f.account(),[50,0]);assert.equal(f.count("core_dispatch_settlements"),0);
});
test("release is allowed only before intent/claim, never on duplicate claim",async t=>{
 const f=await fixture(t),a=await f.args(),reservation=await f.budget.reserveBudget(a);
 assert.equal((await f.budget.releaseReservation({...a,reservation})).released,true);
 assert.deepEqual(f.account(),[0,0]);
 const b=await f.claimed(await f.args("t2"));
 assert.deepEqual(await f.budget.releaseReservation(b),{released:false});assert.deepEqual(f.account(),[50,0]);
});
test("lost reservation acknowledgement retains hold and quarantines then releases with durable no-claim proof",async t=>{
 const f=await fixture(t),a=await f.args();
 f.failAfter("INSERT INTO core_dispatch_budget_holds");
 await assert.rejects(f.budget.reserveBudget(a),/lost acknowledgement/);assert.deepEqual(f.account(),[50,0]);
 await f.budget.markUncertain({...a,reason:"budget_reservation_outcome_ambiguous",settled:false});
 assert.equal((await f.budget.inspectReconciliation(a)).state,"open");
 assert.equal((await f.budget.reconcileUnclaimed(a)).resolved,true);
 assert.deepEqual(f.account(),[0,0]);assert.equal((await f.budget.inspectReconciliation(a)).state,"resolved");
 await assert.rejects(f.budget.reserveBudget(a),/reservation_conflict/);
});
test("unresolved intent blocks claim; no-claim reconciliation atomically prevents later dispatch",async t=>{
 const f=await fixture(t),a=await f.args(),reservation=await f.budget.reserveBudget(a);
 const intent=await f.registry.persistDispatchIntent({...a,reservation});
 await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:false});
 await assert.rejects(f.registry.claimDispatch({...a,reservation,intent}),/claim_unconfirmed/);
 await f.budget.reconcileUnclaimed(a);
 await assert.rejects(f.registry.claimDispatch({...a,reservation,intent}),/claim_unconfirmed/);
 assert.deepEqual(f.account(),[0,0]);assert.equal(f.count("core_dispatch_claims"),0);
});
test("lost settlement acknowledgement reconciles without second debit and atomically appends journal",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args());
 f.failAfter("INSERT INTO core_dispatch_settlements");
 await assert.rejects(f.budget.settleBudget(a),/lost acknowledgement/);
 assert.deepEqual(f.account(),[0,13]);
 await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:true});
 await assert.rejects(f.budget.reconcileUnclaimed(a),/no_claim_unproven/);
 const out=await f.budget.reconcileClaimed(a);
 assert.equal(out.finished,true);assert.equal(f.count("core_task_events"),2);assert.deepEqual(f.account(),[0,13]);
 assert.equal((await f.budget.inspectReconciliation(a)).state,"resolved");
 const state=await f.readPorts.loadTask({principal:a.principal,workspaceId:"w1",taskId:"t1"});
 assert.equal(state.status,"succeeded");assert.equal(state.revision,2);
});
test("finish journal CAS is atomic and a committed result is replay-safe",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args()),settlement=await f.budget.settleBudget(a);
 f.sql.exec("CREATE TRIGGER fail_event BEFORE INSERT ON core_task_events WHEN NEW.revision=2 BEGIN SELECT RAISE(ABORT,'injected'); END");
 await assert.rejects(f.budget.finishTask({...a,settlement}),/injected/);assert.equal(f.count("core_task_events"),0);
 f.sql.exec("DROP TRIGGER fail_event");f.failBatch();
 const x=await f.budget.finishTask({...a,settlement});
 assert.equal(x.finished,true);assert.deepEqual(await f.budget.finishTask({...a,settlement}),x);
 assert.equal(f.count("core_task_events"),2);assert.deepEqual(f.account(),[0,13]);
});
test("completed step clears active fence without deleting historical claim",async t=>{
 const f=await fixture(t,{steps:["s1","s2"]}),a=await f.claimed(await f.args());
 await f.budget.finishTask({...a,settlement:await f.budget.settleBudget(a)});
 const b=await f.claimed(await f.args("t1","s2"));
 await f.budget.finishTask({...b,settlement:await f.budget.settleBudget(b)});
 assert.equal(f.count("core_dispatch_claims"),2);assert.equal(f.count("core_task_events"),4);
 assert.deepEqual(f.account(),[0,26]);
});
test("revoked session cannot settle, but in-flight ambiguity can still be fenced",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args());
 f.sql.exec("DELETE FROM sessions");
 await assert.rejects(f.budget.settleBudget(a),/claim_binding_mismatch/);
 assert.equal((await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:false})).fenced,true);
 assert.equal(await f.budget.inspectReconciliation(a),null);assert.deepEqual(f.account(),[50,0]);
});
test("dispatcher composes actual budget, intent, claim, settlement and finish; no provider retries",async t=>{
 const f=await fixture(t),a=await f.args();let calls=0;
 const dispatcher=createCoreDispatcher({ports:{...f.readPorts,...f.registry,...f.budget,
  authorizeStep:async()=>a.admission,verifyApproval:async()=>null,
  dispatchOnce:async()=>{calls++;return {accepted:true,executionRef:"execution:t1:s1"};},
  observeOutcome:async()=>({authoritative:true,receiptRef:"receipt:execution:t1:s1",actualCostMicroUsd:13,outcome:"succeeded"})}});
 const req={requestId:"client",operationKey:a.operationKey,workspaceId:"w1",taskId:"t1",stepId:"s1",action:"chat.reply",expectedRevision:0};
 assert.equal((await dispatcher.dispatch(req)).status,"completed");
 assert.equal((await dispatcher.dispatch(req)).status,"blocked");
 assert.equal(calls,1);assert.deepEqual(f.account(),[0,13]);assert.equal(f.count("core_task_events"),2);
});
test("repeated reconciliation returns the same terminal result, including a late finish acknowledgement",async t=>{
 const f=await fixture(t),a=await f.claimed(await f.args()),settlement=await f.budget.settleBudget(a);
 await f.budget.finishTask({...a,settlement});
 await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:true});
 assert.equal((await f.budget.inspectReconciliation(a)).state,"open");
 const result=await f.budget.reconcileClaimed(a);
 assert.deepEqual(await f.budget.reconcileClaimed(a),result);
 assert.equal((await f.budget.inspectReconciliation(a)).state,"resolved");
 assert.equal(f.count("core_task_events"),2);assert.deepEqual(f.account(),[0,13]);
});
test("a registry pin alone never grants permission for a dispatch intent",async t=>{
 const f=await fixture(t),a=await f.args();
 await f.registry.registerOperation(a);
 const reservation={reserved:true,reservationRef:"synthetic-pin",reservedMicroUsd:50};
 await f.db.batch(await f.registry.prepareReservationPin({...a,reservation}));
 await assert.rejects(f.registry.persistDispatchIntent({...a,reservation}),/durable technical hold required/);
 assert.equal(f.count("core_dispatch_claims"),0);assert.deepEqual(f.account(),[0,0]);
});
