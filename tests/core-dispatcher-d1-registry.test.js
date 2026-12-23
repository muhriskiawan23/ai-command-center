import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {createCoreDispatcher} from "../src/core/dispatcher.js";
import {createCoreD1Registry} from "../src/core/dispatcher-d1-registry.js";
import {deriveCoreReservationBinding,createCoreOperationIdentity} from "../src/core/dispatcher-operation-identity.js";
import {createCoreD1ReadPorts} from "../src/core/dispatcher-d1-read.js";

const schema=readFileSync(new URL("../evaluation/core-dispatcher-registry-candidate.sql",import.meta.url),"utf8");
const hash="a".repeat(64),secret=new Uint8Array(32).fill(7);
const reservation={reserved:true,reservationRef:"hold:1",reservedMicroUsd:10};
const derive=createCoreOperationIdentity({keyVersion:"v1",secret});
async function fixture(t){
 const sql=new DatabaseSync(":memory:");
 t.after(()=>sql.close());
 sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('u1'),('u2');
 CREATE TABLE sessions(user_id TEXT,token_hash TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE TABLE core_workspaces(user_id TEXT,id TEXT,PRIMARY KEY(user_id,id));
 CREATE TABLE core_tasks(user_id TEXT,workspace_id TEXT,id TEXT,PRIMARY KEY(user_id,workspace_id,id));
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_json TEXT);
 INSERT INTO core_workspaces VALUES('u1','w1'),('u2','w2');
 INSERT INTO core_tasks VALUES('u1','w1','t1'),('u2','w2','t1');
 INSERT INTO core_task_journals VALUES('u1','w1','t1','[]',0),('u2','w2','t1','[]',0);`);
 sql.prepare("INSERT INTO sessions VALUES('u1',?,unixepoch()+3600)").run(hash);
 sql.exec(schema);
 sql.exec("INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('u1','w1',1000)");
 let failAfter=null;
 const db={prepare(query){return {bind(...args){return {
   async first(){return sql.prepare(query).get(...args)??null;},
   async all(){const results=sql.prepare(query).all(...args);
      if(failAfter&&query.includes(failAfter)){failAfter=null;throw Error("lost acknowledgement");}
      return {success:true,results};}
 };}};}};
 const readPorts=createCoreD1ReadPorts({db,httpRequest:new Request("https://example.test/api/chat",{method:"POST"}),
    resolveSession:async()=>({id:"u1"}),resolveSessionHash:async()=>hash});
 const principal=await readPorts.authenticate();
 const registry=createCoreD1Registry({db,readPorts,deriveOperationIdentity:derive});
 const admission={allowed:true,requiresApproval:false,admissionRef:"admit1",admissionDigest:"c".repeat(64),
    policyVersion:"p1",provider:"provider",model:"model",pricingVersion:"price1",maxCostMicroUsd:100,
    expiresAt:Math.floor(Date.now()/1000)+3600};
 async function args(stepId="s1",r=reservation,changes={}){
   const a={principal,workspaceId:"w1",task:{taskId:"t1",revision:0,stopping:false,status:"pending"},
     step:{id:stepId,capability:"chat",action:"chat.reply",status:"pending",approvalRef:null},
     admission,approval:null,reservation:r,...changes};
   return {...a,operationKey:(await derive(a)).operationKey};
 }
 async function batch(stmts){
   sql.exec("BEGIN");
   try{for(const s of stmts)await s.all();sql.exec("COMMIT");}
   catch(e){sql.exec("ROLLBACK");throw e;}
 }
 async function pin(a){
   const i=await derive(a),binding=await deriveCoreReservationBinding(i,a.reservation);
   const insert=db.prepare("INSERT INTO core_dispatch_budget_holds(user_id,workspace_id,task_id,operation_key,binding_digest,reservation_ref,reserved_micro_usd) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
     .bind(i.userId,i.workspaceId,i.taskId,i.operationKey,binding,a.reservation.reservationRef,a.reservation.reservedMicroUsd);
   await batch([insert,...await registry.prepareReservationPin(a)]);
 }
 async function ready(a){await registry.registerOperation(a);await pin(a);return registry.persistDispatchIntent(a);}
 const rows=()=>sql.prepare("SELECT * FROM core_dispatch_operations ORDER BY step_id").all();
 const claims=()=>sql.prepare("SELECT * FROM core_dispatch_claims").all();
 return {sql,registry,args,batch,pin,ready,rows,claims,readPorts,failAfter:value=>{failAfter=value;}};
}
test("pre-reservation HMAC is stable, versioned and independent of client correlation and reservation",async t=>{
 const f=await fixture(t),a=await f.args();
 const x=await derive(a),y=await derive({...a,requestId:"different",operationKey:"forged",reservation:{...reservation,reservationRef:"another"}});
 assert.deepEqual(x,y);assert.match(x.operationKey,/^v1:[a-f0-9]{64}$/);
 const z=await derive({...a,admission:{...a.admission,provider:"other"}});
 assert.notEqual(x.operationKey,z.operationKey);
 const rotated=await createCoreOperationIdentity({keyVersion:"v2",secret})(a);
 assert.notEqual(rotated.operationKey,x.operationKey);assert.equal(rotated.identityDigest,x.identityDigest);
 await assert.rejects(derive({...a,step:{...a.step,capability:"forge"}}),/invalid_dispatch_identity/);
 await assert.rejects(derive({...a,approval:{verified:true}}),/invalid_dispatch_identity/);
});
test("registry rejects forged operation keys and copied principals before mutation",async t=>{
 const f=await fixture(t),a=await f.args();
 await assert.rejects(f.registry.registerOperation({...a,operationKey:"client"}),/key_mismatch/);
 await assert.rejects(f.registry.registerOperation({...a,principal:{...a.principal}}),/session_unverified/);
 assert.equal(f.rows().length,0);
});
test("registration is replay-safe; a key rotation cannot register the same identity twice",async t=>{
 const f=await fixture(t),a=await f.args();
 assert.equal((await f.registry.registerOperation(a)).created,true);
 assert.equal((await f.registry.registerOperation(a)).created,false);
 assert.equal(f.rows().length,1);
 const {db}= {db:{prepare(q){return {bind(...v){return {async all(){return {success:true,results:f.sql.prepare(q).all(...v)}}}}}}}};
 const d2=createCoreOperationIdentity({keyVersion:"v2",secret});
 const r2=createCoreD1Registry({db,readPorts:f.readPorts,deriveOperationIdentity:d2});
 await assert.rejects(r2.registerOperation({...a,operationKey:(await d2(a)).operationKey}),/conflict_or_stale/);
 assert.equal(f.rows().length,1);
});
test("reservation pin requires registration and exact replay; conflicting pin rolls back batch",async t=>{
 const f=await fixture(t),a=await f.args();
 await assert.rejects(f.pin(a));
 await f.registry.registerOperation(a);await f.pin(a);await f.pin(a);
 assert.equal(f.rows()[0].state,"pinned");
 await assert.rejects(f.pin({...a,reservation:{...reservation,reservationRef:"hold:other"}}));
 assert.equal(f.rows()[0].reservation_ref,reservation.reservationRef);
 await assert.rejects(f.registry.persistDispatchIntent({...a,reservation:{...reservation,reservedMicroUsd:11}}),/intent_unconfirmed/);
 assert.equal(f.rows()[0].state,"pinned");
});
test("claim is one shot; repeated and concurrent confirmations never return two winners",async t=>{
 const f=await fixture(t),a=await f.args(),intent=await f.ready(a);
 const got=await Promise.all([f.registry.claimDispatch({...a,intent}),f.registry.claimDispatch({...a,intent})]);
 assert.equal(got.filter(x=>x.claimed).length,1);
 assert.equal(got.filter(x=>!x.claimed).length,1);
 assert.equal(f.claims().length,1);assert.equal(f.rows()[0].state,"claimed");
 await assert.rejects(f.registry.persistDispatchIntent(a),/intent_unconfirmed/);
});
test("task-wide intent fence blocks a competing step before claim",async t=>{
 const f=await fixture(t),a=await f.args(),b=await f.args("s2",{...reservation,reservationRef:"hold:2"});
 await f.registry.registerOperation(a);await f.pin(a);
 await f.registry.registerOperation(b);await f.pin(b);
 const results=await Promise.allSettled([f.registry.persistDispatchIntent(a),f.registry.persistDispatchIntent(b)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 const i=results.findIndex(x=>x.status==="fulfilled");
 assert.equal((await f.registry.claimDispatch({...[a,b][i],intent:results[i].value})).claimed,true);
 assert.equal(f.claims().length,1);
});
test("lost intent acknowledgement is never reissued, even for a different step",async t=>{
 const f=await fixture(t),a=await f.args(),b=await f.args("s2",{...reservation,reservationRef:"hold:2"});
 await f.registry.registerOperation(a);await f.pin(a);
 f.failAfter("SET state='intent'");
 await assert.rejects(f.registry.persistDispatchIntent(a),/lost acknowledgement/);
 assert.equal(f.rows()[0].state,"intent");
 await assert.rejects(f.registry.persistDispatchIntent(a),/intent_unconfirmed/);
 await f.registry.registerOperation(b);await f.pin(b);
 await assert.rejects(f.registry.persistDispatchIntent(b),/intent_unconfirmed/);
 assert.equal(f.claims().length,0);
});
test("lost claim acknowledgement keeps the claim and fence; a retry is a confirmed loser",async t=>{
 const f=await fixture(t),a=await f.args(),intent=await f.ready(a);
 f.failAfter("INSERT INTO core_dispatch_claims");
 await assert.rejects(f.registry.claimDispatch({...a,intent}),/lost acknowledgement/);
 assert.equal(f.rows()[0].state,"claimed");assert.equal(f.claims().length,1);
 assert.equal((await f.registry.claimDispatch({...a,intent})).claimed,false);
});
test("claim transition failure atomically rolls back the claim insert",async t=>{
 const f=await fixture(t),a=await f.args(),intent=await f.ready(a);
 f.sql.exec("CREATE TRIGGER test_fail BEFORE UPDATE OF state ON core_dispatch_operations WHEN NEW.state='claimed' BEGIN SELECT RAISE(ABORT,'injected'); END");
 await assert.rejects(f.registry.claimDispatch({...a,intent}),/injected/);
 assert.equal(f.claims().length,0);assert.equal(f.rows()[0].state,"intent");
});
test("revoked session, stale revision, expired admission and foreign workspace cannot claim",async t=>{
 for(const scenario of ["session","revision","expiry","workspace"]){
   const f=await fixture(t);
   const a=await f.args(),intent=await f.ready(a);
   if(scenario==="session")f.sql.exec("DELETE FROM sessions");
   if(scenario==="revision")f.sql.exec("UPDATE core_task_journals SET revision=1 WHERE user_id='u1'");
   if(scenario==="expiry")f.sql.exec("UPDATE sessions SET expires_at=unixepoch()");
   if(scenario==="workspace"){
     assert.throws(()=>f.sql.exec("DELETE FROM core_workspaces WHERE user_id='u1'"),/reconciliation required/);
     // Simulate inconsistent data after an external restore; guard still fails closed.
     f.sql.exec("PRAGMA foreign_keys=OFF; DROP TRIGGER core_dispatch_workspace_retention; DELETE FROM core_workspaces WHERE user_id='u1'");
   }
   await assert.rejects(f.registry.claimDispatch({...a,intent}),/claim_unconfirmed/);
   assert.equal(f.claims().length,0);assert.equal(f.rows()[0].state,"intent");
 }
});
test("wrong intent reference cannot claim; evidence cannot be deleted by task cascade",async t=>{
 const f=await fixture(t),a=await f.args(),intent=await f.ready(a);
 await assert.rejects(f.registry.claimDispatch({...a,intent:{...intent,intentRef:"intent:wrong"}}),/claim_unconfirmed/);
 assert.equal(f.claims().length,0);
 assert.equal((await f.registry.claimDispatch({...a,intent})).claimed,true);
 assert.throws(()=>f.sql.exec("DELETE FROM core_task_journals WHERE user_id='u1'"),/retention pending/);
 assert.equal(f.claims().length,1);
});

test("registry rejects expired admission and immutable pin/claim mutation",async t=>{
 const f=await fixture(t),a=await f.args();
 const expired=await f.args("s2",reservation,{admission:{...a.admission,expiresAt:Math.floor(Date.now()/1000)-1}});
 await assert.rejects(f.registry.registerOperation(expired),/conflict_or_stale/);
 const intent=await f.ready(a);
 assert.throws(()=>f.sql.exec("UPDATE core_dispatch_operations SET reserved_micro_usd=11"),/immutable dispatch operation/);
 assert.equal((await f.registry.claimDispatch({...a,intent})).claimed,true);
 assert.throws(()=>f.sql.exec("UPDATE core_dispatch_operations SET state='pinned'"),/immutable dispatch operation/);
 assert.throws(()=>f.sql.exec("DELETE FROM core_dispatch_claims"),/retention pending/);
});

test("kernel uses actual registry; ambiguous claim acknowledgement never invokes provider",async t=>{
 const f=await fixture(t),a=await f.args();
 const plan=JSON.stringify([{id:"s1",capability:"chat",action:"chat.reply",dependsOn:[]}]);
 f.sql.prepare("UPDATE core_task_journals SET plan_json=? WHERE user_id='u1'").run(plan);
 let calls=0,uncertain=0,released=0;
 const dispatcher=createCoreDispatcher({ports:{
   ...f.readPorts,authorizeStep:async()=>a.admission,verifyApproval:async()=>null,
   reserveBudget:async args=>{const bound={...args,reservation};await f.registry.registerOperation(bound);await f.pin(bound);return reservation;},
   persistDispatchIntent:f.registry.persistDispatchIntent,claimDispatch:f.registry.claimDispatch,
   dispatchOnce:async()=>{calls++;return {accepted:true,executionRef:"exec1"};},
   observeOutcome:async()=>({authoritative:true,outcome:"succeeded",receiptRef:"receipt1",actualCostMicroUsd:1}),
   settleBudget:async()=>({settled:true,settlementRef:"settle1",receiptRef:"receipt1"}),
   finishTask:async()=>({finished:true,receiptRef:"receipt1",settlementRef:"settle1"}),
   releaseReservation:async()=>{released++;},markUncertain:async()=>{uncertain++;}
 }});
 f.failAfter("INSERT INTO core_dispatch_claims");
 const result=await dispatcher.dispatch({requestId:"client1",operationKey:a.operationKey,workspaceId:"w1",taskId:"t1",stepId:"s1",action:"chat.reply",expectedRevision:0});
 assert.equal(result.reason,"reconciliation_required");assert.equal(calls,0);assert.equal(uncertain,1);assert.equal(released,0);
 assert.equal(f.claims().length,1);
});
