// Runs the actual registry adapter against fresh native Workerd D1 only.
// No provider calls, production database IDs, tokens, or remote bindings.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile,mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
import {createCoreD1BudgetPorts} from "../../src/core/dispatcher-d1-budget.js";
import {createCoreD1Registry} from "../../src/core/dispatcher-d1-registry.js";
import {createCoreD1ReadPorts} from "../../src/core/dispatcher-d1-read.js";
import {deriveCoreReservationBinding,createCoreOperationIdentity} from "../../src/core/dispatcher-operation-identity.js";
const path=process.argv[2];
if(!path||!path.startsWith("/"))throw Error("absolute local Wrangler path required");
const {getPlatformProxy}=await import(pathToFileURL(resolve(path)));
const ddl=await readFile(new URL("../../evaluation/core-dispatcher-registry-candidate.sql",import.meta.url),"utf8");
// Split only at CREATE headers; trigger-body semicolons stay intact.
const statements=ddl.replace(/^\s*--.*$/gm,"").trim().split(/\n(?=CREATE )/).map(s=>s.trim()).filter(Boolean);
const sessionHash="a".repeat(64);
const derive=createCoreOperationIdentity({keyVersion:"v1",secret:new Uint8Array(32).fill(7)});
async function fresh(t){
 const dir=await mkdtemp(join(tmpdir(),"bor-dispatch-registry-"));
 let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,"wrangler.json");
 await writeFile(configPath,JSON.stringify({name:"bor-registries-local",compatibility_date:"2026-10-28",
  d1_databases:[{binding:"DB",database_name:"bor-registry-local",database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;
 const init=[
  "CREATE TABLE users(id TEXT PRIMARY KEY)",
  "CREATE TABLE sessions(user_id TEXT REFERENCES users(id) ON DELETE CASCADE,token_hash TEXT PRIMARY KEY,expires_at INTEGER)",
  "CREATE TABLE core_workspaces(user_id TEXT REFERENCES users(id) ON DELETE CASCADE,id TEXT UNIQUE,PRIMARY KEY(user_id,id))",
  "CREATE TABLE core_tasks(user_id TEXT,workspace_id TEXT,id TEXT,request_id TEXT,created_at INTEGER,PRIMARY KEY(user_id,workspace_id,id),FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE)",
  "CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER,PRIMARY KEY(user_id,workspace_id,task_id),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE)",
  "CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_id TEXT,event_json TEXT,PRIMARY KEY(user_id,workspace_id,task_id,revision),UNIQUE(user_id,workspace_id,task_id,event_id),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_task_journals(user_id,workspace_id,task_id) ON DELETE CASCADE)",
  "CREATE TABLE core_task_outbox(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,receipt_ref TEXT,PRIMARY KEY(user_id,workspace_id,task_id,revision),FOREIGN KEY(user_id,workspace_id,task_id,revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE)",
  "CREATE TRIGGER core_task_event_outbox AFTER INSERT ON core_task_events BEGIN INSERT INTO core_task_outbox(user_id,workspace_id,task_id,revision) VALUES(NEW.user_id,NEW.workspace_id,NEW.task_id,NEW.revision); END",
  "INSERT INTO users VALUES('u1')",
  "INSERT INTO core_workspaces VALUES('u1','w1')",
  "INSERT INTO core_tasks(user_id,workspace_id,id) VALUES('u1','w1','t1')",
  "INSERT INTO core_task_journals VALUES('u1','w1','t1','[]',0)"
 ];
 const results=await db.batch([...init,...statements].map(x=>db.prepare(x)));
 assert.ok(results.every(x=>x.success===true));
 await db.prepare("INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('u1','w1',1000)").run();
 await db.prepare("INSERT INTO sessions VALUES('u1',?,unixepoch()+3600)").bind(sessionHash).run();
 let fail=null;
 const wrapped={prepare(sql){return {bind(...values){const statement=db.prepare(sql).bind(...values);return {
   first:()=>statement.first(),async all(){const result=await statement.all();
     if(fail&&sql.includes(fail)){fail=null;throw Error("lost acknowledgement");}
     return result;
   }
 };}};}};
 const readPorts=createCoreD1ReadPorts({db,httpRequest:new Request("https://example.test/api/chat",{method:"POST"}),
    resolveSession:async()=>({id:"u1"}),resolveSessionHash:async()=>sessionHash});
 const principal=await readPorts.authenticate();
 const registry=createCoreD1Registry({db:wrapped,readPorts,deriveOperationIdentity:derive});
 const nativeRegistry=createCoreD1Registry({db,readPorts,deriveOperationIdentity:derive});
 async function args(stepId="s1"){
   const a={principal,workspaceId:"w1",task:{taskId:"t1",revision:0,stopping:false,status:"pending"},
    step:{id:stepId,capability:"chat",action:"chat.reply",status:"pending",approvalRef:null},
    admission:{allowed:true,requiresApproval:false,admissionRef:"admit1",admissionDigest:"c".repeat(64),
      policyVersion:"p1",provider:"p",model:"m",pricingVersion:"p1",maxCostMicroUsd:100,expiresAt:Math.floor(Date.now()/1000)+3600},
    approval:null,reservation:{reserved:true,reservationRef:"hold:"+stepId,reservedMicroUsd:10}};
   return {...a,operationKey:(await derive(a)).operationKey};
 }
 async function pin(a){
   const i=await derive(a),binding=await deriveCoreReservationBinding(i,a.reservation);
   const insert=db.prepare("INSERT INTO core_dispatch_budget_holds(user_id,workspace_id,task_id,operation_key,binding_digest,reservation_ref,reserved_micro_usd) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
     .bind(i.userId,i.workspaceId,i.taskId,i.operationKey,binding,a.reservation.reservationRef,a.reservation.reservedMicroUsd);
   const results=await db.batch([insert,...await nativeRegistry.prepareReservationPin(a)]);
   assert.ok(results.every(x=>x.success===true));
 }
 async function prepare(a){await registry.registerOperation(a);await pin(a);}
 async function count(){return (await db.prepare("SELECT count(*) AS n FROM core_dispatch_claims").first()).n;}
 const budget=createCoreD1BudgetPorts({db,readPorts,registry:nativeRegistry,deriveOperationIdentity:derive,
   verifyReceipt:async input=>({authoritative:true,...input,receiptRef:"receipt:"+input.executionRef,evidenceDigest:"d".repeat(64),actualCostMicroUsd:3,outcome:"succeeded"})});
 return {db,registry,args,pin,prepare,count,budget,readPorts,failAfter:value=>{fail=value;}};
}
test("native D1 concurrent registration, pin and one-shot claim",async t=>{
 const f=await fresh(t),a=await f.args();
 const registrations=await Promise.all(Array.from({length:8},()=>f.registry.registerOperation(a)));
 assert.equal(registrations.filter(x=>x.created).length,1);
 await f.pin(a);await f.pin(a);
 await assert.rejects(f.pin({...a,reservation:{...a.reservation,reservedMicroUsd:11}}));
 const intent=await f.registry.persistDispatchIntent(a);
 const claims=await Promise.all(Array.from({length:8},()=>f.registry.claimDispatch({...a,intent})));
 assert.equal(claims.filter(x=>x.claimed).length,1);assert.equal(await f.count(),1);
 assert.equal((await f.db.prepare("SELECT state FROM core_dispatch_operations").first()).state,"claimed");
});
test("native D1 simultaneous intents fence an entire task",async t=>{
 const f=await fresh(t),a=await f.args(),b=await f.args("s2");
 await f.prepare(a);await f.prepare(b);
 const attempts=await Promise.allSettled([f.registry.persistDispatchIntent(a),f.registry.persistDispatchIntent(b)]);
 assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
 const i=attempts.findIndex(x=>x.status==="fulfilled");
 assert.equal((await f.registry.claimDispatch({...[a,b][i],intent:attempts[i].value})).claimed,true);
 assert.equal(await f.count(),1);
});
test("native D1 lost intent acknowledgement retains task fence",async t=>{
 const f=await fresh(t),a=await f.args(),b=await f.args("s2");
 await f.prepare(a);await f.prepare(b);
 f.failAfter("SET state='intent'");
 await assert.rejects(f.registry.persistDispatchIntent(a),/lost acknowledgement/);
 await assert.rejects(f.registry.persistDispatchIntent(a),/intent_unconfirmed/);
 await assert.rejects(f.registry.persistDispatchIntent(b),/intent_unconfirmed/);
 assert.equal(await f.count(),0);
});
test("native D1 lost claim acknowledgement and rollback",async t=>{
 const f=await fresh(t),a=await f.args();await f.prepare(a);
 const intent=await f.registry.persistDispatchIntent(a);
 await f.db.prepare("CREATE TRIGGER injected BEFORE UPDATE OF state ON core_dispatch_operations WHEN NEW.state='claimed' BEGIN SELECT RAISE(ABORT,'injected'); END").run();
 await assert.rejects(f.registry.claimDispatch({...a,intent}));
 assert.equal(await f.count(),0);
 await f.db.prepare("DROP TRIGGER injected").run();
 f.failAfter("INSERT INTO core_dispatch_claims");
 await assert.rejects(f.registry.claimDispatch({...a,intent}),/lost acknowledgement/);
 assert.equal(await f.count(),1);
 assert.equal((await f.registry.claimDispatch({...a,intent})).claimed,false);
});
test("native D1 revocation fences claims in the same write",async t=>{
 const f=await fresh(t),a=await f.args();await f.prepare(a);
 const intent=await f.registry.persistDispatchIntent(a);
 await f.db.prepare("DELETE FROM sessions").run();
 await assert.rejects(f.registry.claimDispatch({...a,intent}),/claim_unconfirmed/);
 assert.equal(await f.count(),0);
});

test("native D1 real technical hold and settlement are atomic and idempotent",async t=>{
 const f=await fresh(t),a=await f.args();
 await f.db.prepare("UPDATE core_task_journals SET plan_json=? WHERE user_id='u1'").bind(JSON.stringify([{id:"s1",capability:"chat",action:"chat.reply",dependsOn:[]}])).run();
 const r=await Promise.all(Array.from({length:8},()=>f.budget.reserveBudget(a)));
 assert.ok(r.every(x=>x.reserved&&x.reservationRef===r[0].reservationRef));
 const account=()=>f.db.prepare("SELECT held_micro_usd AS held,spent_micro_usd AS spent FROM core_dispatch_budget_accounts").first();
 assert.deepEqual(await account(),{held:100,spent:0});
 const reservation=r[0],intent=await f.registry.persistDispatchIntent({...a,reservation});
 const claim=await f.registry.claimDispatch({...a,reservation,intent});
 const bound={...a,reservation,intent,claim,executionRef:"execution:1",observed:{authoritative:true,receiptRef:"receipt:execution:1",actualCostMicroUsd:3,outcome:"succeeded"}};
 const settlements=await Promise.all(Array.from({length:8},()=>f.budget.settleBudget(bound)));
 assert.ok(settlements.every(x=>x.settlementRef===settlements[0].settlementRef));
 assert.deepEqual(await account(),{held:0,spent:3});
 await f.budget.markUncertain({...bound,reason:"dispatch_boundary_outcome_ambiguous",settled:true});
 assert.equal((await f.budget.reconcileClaimed(bound)).finished,true);
 assert.equal((await f.budget.inspectReconciliation(bound)).state,"resolved");
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_task_events").first()).n,2);
 assert.deepEqual(await account(),{held:0,spent:3});
});
test("native D1 no-claim reconciliation releases the hold without a dispatch",async t=>{
 const f=await fresh(t),a=await f.args(),reservation=await f.budget.reserveBudget(a);
 const intent=await f.registry.persistDispatchIntent({...a,reservation});
 await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:false});
 await assert.rejects(f.registry.claimDispatch({...a,reservation,intent}),/claim_unconfirmed/);
 assert.equal((await f.budget.reconcileUnclaimed(a)).resolved,true);
 assert.equal((await f.budget.inspectReconciliation(a)).state,"resolved");
 assert.equal(await f.count(),0);
 assert.deepEqual(await f.db.prepare("SELECT held_micro_usd AS held,spent_micro_usd AS spent FROM core_dispatch_budget_accounts").first(),{held:0,spent:0});
});
test("native D1 settlement and reservation failure injection rolls back counters",async t=>{
 const f=await fresh(t),a=await f.args();
 await f.db.prepare("CREATE TRIGGER fail_pin BEFORE UPDATE OF state ON core_dispatch_operations WHEN NEW.state='pinned' BEGIN SELECT RAISE(ABORT,'injected'); END").run();
 await assert.rejects(f.budget.reserveBudget(a));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_budget_holds").first()).n,0);
 assert.equal((await f.db.prepare("SELECT held_micro_usd AS n FROM core_dispatch_budget_accounts").first()).n,0);
 await f.db.prepare("DROP TRIGGER fail_pin").run();
 const reservation=await f.budget.reserveBudget(a),intent=await f.registry.persistDispatchIntent({...a,reservation});
 const claim=await f.registry.claimDispatch({...a,reservation,intent});
 await f.db.prepare("CREATE TRIGGER fail_debit BEFORE UPDATE OF spent_micro_usd ON core_dispatch_budget_accounts BEGIN SELECT RAISE(ABORT,'injected'); END").run();
 await assert.rejects(f.budget.settleBudget({...a,reservation,claim,executionRef:"execution:2"}));
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_settlements").first()).n,0);
 assert.deepEqual(await f.db.prepare("SELECT held_micro_usd AS held,spent_micro_usd AS spent FROM core_dispatch_budget_accounts").first(),{held:100,spent:0});
});

test("native local D1 Chat composition settles and pins provider evidence",async t=>{
 const {dispatchCoreChat}=await import("../../src/core/dispatcher-chat.js");
 const f=await fresh(t);
 const env={DB:f.db,BOR_CORE_DISPATCH_CHAT_ENABLED:"true",BOR_CORE_DURABLE_CHAT_ADMISSION:"true",BOR_FEEDBACK_REPORT_OWNER_ID:"u1",
  BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:"w1",BOR_CORE_DISPATCH_CHAT_HMAC_KEY:"ab".repeat(32),BOR_CORE_DISPATCH_CHAT_MODEL:"model-1",
  BOR_CORE_DISPATCH_CHAT_API_KEY:"test-key",BOR_CORE_DISPATCH_CHAT_PROJECT:"proj_test",
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:"10000",BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:"20000"};
 let metadata,starts=0,reads=0;
 const args={env,request:new Request("https://example.test/api/chat",{method:"POST",headers:{Origin:"https://example.test"}}),user:{id:"u1"},
  requestId:"a1111111-1111-4111-8111-111111111111",message:"Hello",history:[],language:"en",
  resolveSession:async()=>({id:"u1"}),resolveSessionHash:async()=>sessionHash,
  fetchImpl:async(url,init)=>{
   if(url.endsWith("/input_tokens"))return Response.json({object:"response.input_tokens",input_tokens:10});
   if(init.method==="POST"){starts++;metadata=JSON.parse(init.body).metadata;}else reads++;
   return Response.json({object:"response",id:"resp_test",model:"model-1",service_tier:"default",status:"completed",metadata,tools:[],
    output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"Hello from native D1"}]}],
    usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
  }};
 const result=await dispatchCoreChat(args);assert.equal(result.response,"Hello from native D1");
 assert.equal(starts,1);assert.ok(reads>=2);assert.equal(await f.count(),1);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_chat_executions").first()).n,1);
 assert.deepEqual(await f.db.prepare("SELECT held_micro_usd AS held,spent_micro_usd AS spent FROM core_dispatch_budget_accounts").first(),{held:0,spent:1});
 await assert.rejects(dispatchCoreChat(args));assert.equal(starts,1);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_task_outbox").first()).n,2);
 await assert.rejects(f.db.prepare("DELETE FROM core_tasks WHERE user_id='u1'").run(),/retention pending/);
 await f.db.prepare("DELETE FROM users WHERE id='u1'").run();
 for(const table of ["core_workspaces","core_tasks","core_task_journals","core_task_events","core_task_outbox","sessions",
  "core_dispatch_operations","core_dispatch_claims","core_dispatch_budget_accounts","core_dispatch_budget_holds","core_dispatch_settlements","core_dispatch_chat_executions","core_dispatch_reconciliation"])
   assert.equal((await f.db.prepare("SELECT count(*) n FROM "+table).first()).n,0,table);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_retired_workspaces").first()).n,1);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM pragma_foreign_key_check").first()).n,0);
 await f.db.prepare("INSERT INTO users VALUES('u2')").run();
 await assert.rejects(f.db.prepare("INSERT INTO core_workspaces VALUES('u2','w1')").run(),/cannot be reused/);
 await assert.rejects(dispatchCoreChat(args));assert.equal(starts,1);
});

test("native D1 whole-workspace deletion blocks uncertainty and permits proven release",async t=>{
 const f=await fresh(t),a=await f.args(),reservation=await f.budget.reserveBudget(a);
 const intent=await f.registry.persistDispatchIntent({...a,reservation});
 await f.budget.markUncertain({...a,reason:"dispatch_boundary_outcome_ambiguous",settled:false});
 await assert.rejects(f.db.prepare("DELETE FROM users WHERE id='u1'").run(),/reconciliation required/);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM sessions").first()).n,1);
 assert.equal((await f.db.prepare("SELECT held_micro_usd n FROM core_dispatch_budget_accounts").first()).n,100);
 await assert.rejects(f.registry.claimDispatch({...a,reservation,intent}),/claim_unconfirmed/);
 assert.equal((await f.budget.reconcileUnclaimed(a)).resolved,true);
 await f.db.prepare("DELETE FROM core_workspaces WHERE id='w1'").run();
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_budget_accounts").first()).n,0);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_reconciliation").first()).n,0);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_retired_workspaces").first()).n,1);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM pragma_foreign_key_check").first()).n,0);
});
test("native D1 unused technical account cascades without a tombstone",async t=>{
 const f=await fresh(t);
 await f.db.prepare("DELETE FROM users WHERE id='u1'").run();
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_budget_accounts").first()).n,0);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM core_dispatch_retired_workspaces").first()).n,0);
 assert.equal((await f.db.prepare("SELECT count(*) n FROM pragma_foreign_key_check").first()).n,0);
});
