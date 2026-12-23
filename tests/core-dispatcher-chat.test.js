import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {coreChatPilotEnabled,dispatchCoreChat} from "../src/core/dispatcher-chat.js";
const hash="a".repeat(64),requestId="a1111111-1111-4111-8111-111111111111";
function fixture(t,{limit=50000,badProof=false,losePost=false,revoke=false}={}){
 const sql=new DatabaseSync(":memory:");t.after(()=>sql.close());
 sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',picture TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); INSERT INTO users(id,email,created_at,updated_at) VALUES('u1','u1@example.test',1,1),('u2','u2@example.test',1,1); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);");
 for(const file of ["core-workspace-schema.sql","core-task-journal.sql","core-dispatcher-registry-candidate.sql"])
   sql.exec(readFileSync(new URL("../evaluation/"+file,import.meta.url),"utf8"));
 sql.exec("CREATE TABLE core_task_outbox (user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL,receipt_ref TEXT,PRIMARY KEY(user_id,workspace_id,task_id,revision),UNIQUE(user_id,workspace_id,task_id,receipt_ref),FOREIGN KEY(user_id,workspace_id,task_id,revision) REFERENCES core_task_events(user_id,workspace_id,task_id,revision) ON DELETE CASCADE); CREATE TRIGGER core_task_event_outbox AFTER INSERT ON core_task_events BEGIN INSERT INTO core_task_outbox(user_id,workspace_id,task_id,revision) VALUES(NEW.user_id,NEW.workspace_id,NEW.task_id,NEW.revision); END;");
 sql.exec("INSERT INTO core_workspaces VALUES('w1','u1','Pilot',1),('w2','u2','Other',1)");
 sql.prepare("INSERT INTO sessions(user_id,token_hash,expires_at,created_at) VALUES('u1',?,unixepoch()+3600,unixepoch())").run(hash);
 sql.prepare("INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('u1','w1',?)").run(limit);
 const db={prepare(q){return {bind(...a){const execute=()=>({success:true,results:sql.prepare(q).all(...a)});
   return {first:async()=>sql.prepare(q).get(...a)??null,all:async()=>execute(),execute};}};},
   async batch(stmts){sql.exec("BEGIN");try{const r=stmts.map(s=>s.execute());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 const env={DB:db,BOR_CORE_DISPATCH_CHAT_ENABLED:"true",BOR_CORE_DURABLE_CHAT_ADMISSION:"true",BOR_FEEDBACK_REPORT_OWNER_ID:"u1",
  BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:"w1",BOR_CORE_DISPATCH_CHAT_HMAC_KEY:"ab".repeat(32),BOR_CORE_DISPATCH_CHAT_MODEL:"model-1",
  BOR_CORE_DISPATCH_CHAT_API_KEY:"test-key",BOR_CORE_DISPATCH_CHAT_PROJECT:"proj_test",
  BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:"1000000",BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:"2000000"};
 let calls=[],metadata;
 const count=table=>sql.prepare("SELECT count(*) n FROM "+table).get().n;
 const args={env,request:new Request("https://example.test/api/chat",{method:"POST",headers:{Origin:"https://example.test"}}),user:{id:"u1"},
  requestId,message:"Hello",history:[],conversationId:null,language:"en",resolveSession:async()=>({id:"u1"}),
  resolveSessionHash:async()=>sql.prepare("SELECT token_hash FROM sessions WHERE user_id='u1'").get()?.token_hash,
  fetchImpl:async(url,init)=>{
   const path=new URL(url).pathname;calls.push([init.method,path]);
   assert.equal(count("core_dispatch_claims"),1);
   if(path.endsWith("input_tokens")){if(revoke)sql.exec("DELETE FROM sessions");return Response.json({object:"response.input_tokens",input_tokens:10});}
   if(init.method==="POST"){
    const body=JSON.parse(init.body);metadata=body.metadata;assert.equal(body.max_output_tokens,1024);
    assert.equal(body.store,true);assert.deepEqual(body.tools,[]);
    if(losePost)throw Error("lost provider acknowledgement");
   }
   return Response.json({object:"response",id:"resp_test",model:"model-1",service_tier:"default",status:"completed",
    metadata:init.method==="GET"&&badProof?{bor_dispatch_correlation:"wrong"}:metadata,tools:[],
    output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"Hello from Dispatcher"}]}],
    usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
  }};
 return {args,sql,calls,count};
}
test("owner pilot is explicit and default off",()=>{
 assert.equal(coreChatPilotEnabled({}, {id:"u1"}),false);
 assert.equal(coreChatPilotEnabled({BOR_CORE_DISPATCH_CHAT_ENABLED:"true",BOR_FEEDBACK_REPORT_OWNER_ID:"u1"},{id:"u2"}),false);
});
test("real kernel + D1 ports + bounded transport finalize one chat; duplicate cannot call provider",async t=>{
 const f=fixture(t),r=await dispatchCoreChat(f.args);
 assert.equal(r.response,"Hello from Dispatcher");assert.equal(f.count("core_dispatch_claims"),1);
 assert.equal(f.count("core_dispatch_chat_executions"),1);assert.equal(f.count("core_dispatch_settlements"),1);
 assert.equal(f.count("core_task_events"),2);assert.equal(f.count("core_task_outbox"),2);
 const account=f.sql.prepare("SELECT * FROM core_dispatch_budget_accounts").get();
 assert.equal(account.held_micro_usd,0);assert.equal(account.spent_micro_usd,20);
 assert.equal(f.calls.filter(c=>c[0]==="POST"&&c[1]==="/v1/responses").length,1);
 assert.ok(f.calls.filter(c=>c[0]==="GET").length>=2);
 await assert.rejects(dispatchCoreChat({...f.args,message:"different"}));
 assert.equal(f.calls.filter(c=>c[0]==="POST"&&c[1]==="/v1/responses").length,1);
});
test("budget denial blocks all provider calls",async t=>{
 const f=fixture(t,{limit:1});await assert.rejects(dispatchCoreChat(f.args));assert.equal(f.calls.length,0);
});
test("incorrect receipt leaves claim, hold and reconciliation; no retry",async t=>{
 const f=fixture(t,{badProof:true});await assert.rejects(dispatchCoreChat(f.args));
 assert.equal(f.count("core_dispatch_settlements"),0);assert.equal(f.count("core_dispatch_reconciliation"),1);
 const n=f.calls.length;await assert.rejects(dispatchCoreChat(f.args));assert.equal(f.calls.length,n);
});
test("lost provider response retains hold without another POST",async t=>{
 const f=fixture(t,{losePost:true});await assert.rejects(dispatchCoreChat(f.args));assert.equal(f.count("core_dispatch_claims"),1);
 assert.equal(f.count("core_dispatch_reconciliation"),1);const n=f.calls.length;
 await assert.rejects(dispatchCoreChat(f.args));assert.equal(f.calls.length,n);
});
test("revocation before generation prevents provider POST",async t=>{
 const f=fixture(t,{revoke:true});await assert.rejects(dispatchCoreChat(f.args));
 assert.deepEqual(f.calls,[["POST","/v1/responses/input_tokens"]]);
});
test("wrong origin, owner, workspace and missing durable admission fail before provider",async t=>{
 const f=fixture(t);
 for(const args of [{...f.args,request:new Request("https://example.test/api/chat",{method:"POST"})},
 {...f.args,user:{id:"u2"}},{...f.args,env:{...f.args.env,BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:"w2"}},
 {...f.args,env:{...f.args.env,BOR_CORE_DURABLE_CHAT_ADMISSION:"false"}}]) await assert.rejects(dispatchCoreChat(args));
 assert.equal(f.calls.length,0);assert.equal(f.count("core_tasks"),0);
});

const scopedLedger=["core_dispatch_operations","core_dispatch_claims","core_dispatch_budget_accounts",
 "core_dispatch_budget_holds","core_dispatch_settlements","core_dispatch_reconciliation","core_dispatch_chat_executions"];
function assertCleanScope(f){
 for(const table of [...scopedLedger,"core_tasks","core_task_journals","core_task_events","core_task_outbox"])
   assert.equal(f.sql.prepare("SELECT count(*) n FROM "+table+" WHERE user_id='u1'").get().n,0,table);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM pragma_foreign_key_check").get().n,0);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM core_workspaces WHERE user_id='u2'").get().n,1);
}
test("unused provisioned technical account does not block account deletion",t=>{
 const f=fixture(t);f.sql.exec("DELETE FROM users WHERE id='u1'");
 assertCleanScope(f);assert.equal(f.count("users"),1);assert.equal(f.count("sessions"),0);
 assert.equal(f.count("core_dispatch_retired_workspaces"),0);
});
for(const parent of ["workspace","user"])test("settled dispatcher allows "+parent+" deletion and preserves unrelated scope",async t=>{
 const f=fixture(t);await dispatchCoreChat(f.args);
 // Direct deletion or task pruning cannot reset a live scope's one-shot fence.
 for(const table of scopedLedger.filter(x=>x!=="core_dispatch_reconciliation"))
   assert.throws(()=>f.sql.exec("DELETE FROM "+table+" WHERE user_id='u1'"),/retention pending/);
 assert.throws(()=>f.sql.exec("DELETE FROM core_tasks WHERE user_id='u1'"),/retention pending/);
 f.sql.exec(parent==="user"?"DELETE FROM users WHERE id='u1'":"DELETE FROM core_workspaces WHERE id='w1'");
 assertCleanScope(f);
 assert.equal(f.count("core_dispatch_retired_workspaces"),1);
 assert.throws(()=>f.sql.exec("INSERT INTO core_workspaces VALUES('w1','u2','Reuse',1)"),/cannot be reused/);
 assert.throws(()=>f.sql.exec("UPDATE core_workspaces SET id='w1' WHERE id='w2'"),/cannot be reused/);
 assert.throws(()=>f.sql.exec("DELETE FROM core_dispatch_retired_workspaces"),/retention pending/);
 await assert.rejects(dispatchCoreChat(f.args));assert.equal(f.calls.filter(c=>c[0]==="POST"&&c[1]==="/v1/responses").length,1);
});
for(const options of [{badProof:true},{losePost:true}])test("unresolved dispatch preserves whole scope: "+JSON.stringify(options),async t=>{
 const f=fixture(t,options);await assert.rejects(dispatchCoreChat(f.args));
 const before=Object.fromEntries(scopedLedger.map(x=>[x,f.count(x)]));
 for(const sql of ["DELETE FROM core_workspaces WHERE id='w1'","DELETE FROM users WHERE id='u1'"]){
   assert.throws(()=>f.sql.exec(sql),/reconciliation required/);
   assert.deepEqual(Object.fromEntries(scopedLedger.map(x=>[x,f.count(x)])),before);
   assert.equal(f.count("users"),2);assert.equal(f.count("sessions"),1);assert.equal(f.count("core_dispatch_retired_workspaces"),0);
 }
 assert.equal(f.sql.prepare("SELECT count(*) n FROM pragma_foreign_key_check").get().n,0);
});

test("clean budget denial has no effect and does not block account deletion",async t=>{
 const f=fixture(t,{limit:1});await assert.rejects(dispatchCoreChat(f.args));
 assert.equal(f.calls.length,0);assert.equal(f.count("core_dispatch_claims"),0);
 f.sql.exec("DELETE FROM users WHERE id='u1'");
 assertCleanScope(f);assert.equal(f.count("core_dispatch_retired_workspaces"),1);
});

test("one unresolved workspace rolls back deletion of every workspace of the account",async t=>{
 const f=fixture(t,{badProof:true});
 f.sql.exec("INSERT INTO core_workspaces VALUES('w3','u1','Another',1); INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('u1','w3',100)");
 await assert.rejects(dispatchCoreChat(f.args));
 assert.throws(()=>f.sql.exec("DELETE FROM users WHERE id='u1'"),/reconciliation required/);
 assert.equal(f.count("core_workspaces"),3);assert.equal(f.count("core_dispatch_budget_accounts"),2);
 assert.equal(f.count("core_dispatch_retired_workspaces"),0);assert.equal(f.count("sessions"),1);
 // A separate eligible workspace isn't blocked by another scope's hold.
 f.sql.exec("DELETE FROM core_workspaces WHERE id='w3'");
 assert.equal(f.count("core_dispatch_budget_accounts"),1);assert.equal(f.count("core_dispatch_claims"),1);
});
