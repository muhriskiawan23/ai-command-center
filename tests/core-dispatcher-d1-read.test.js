import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createCoreD1ReadPorts} from "../src/core/dispatcher-d1-read.js";
import {createCoreDispatcher} from "../src/core/dispatcher.js";
import {prepareAuthorizedTaskJournalRead,prepareTaskJournalRead} from "../src/core/task-journal-read.js";

// Real SQLite executes the D1-shaped SQL; no hosted D1 or production writes.
function fixture(t,{resolveSession,resolveSessionHash,onJournalRead}={}){
 const sql=new DatabaseSync(":memory:");
 t.after(()=>sql.close());
 sql.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
 CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at INTEGER);
 CREATE TABLE core_workspaces(id TEXT,user_id TEXT,PRIMARY KEY(id,user_id));
 CREATE TABLE core_tasks(id TEXT,user_id TEXT,workspace_id TEXT,PRIMARY KEY(id,user_id,workspace_id));
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,plan_json TEXT,revision INTEGER);
 CREATE TABLE core_task_events(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,event_json TEXT);
 INSERT INTO users VALUES('u1'),('u2');
 INSERT INTO core_workspaces VALUES('w1','u1'),('w2','u2'),('w3','u1');
 INSERT INTO core_tasks VALUES('t1','u1','w1'),('t1','u2','w2'),('t3','u1','w3');`);
 const sessionHash="a".repeat(64),otherHash="b".repeat(64);
 sql.prepare("INSERT INTO sessions VALUES(?,?,unixepoch()+3600)").run(sessionHash,"u1");
 sql.prepare("INSERT INTO sessions VALUES(?,?,unixepoch()+3600)").run(otherHash,"u2");
 const plan=JSON.stringify([{id:"s1",capability:"chat",action:"chat.reply",dependsOn:[]}]);
 for(const scope of [["u1","w1","t1"],["u2","w2","t1"],["u1","w3","t3"]]){
   sql.prepare("INSERT INTO core_task_journals VALUES(?,?,?,?,0)").run(...scope,plan);
 }
 const queries=[];
 const db={prepare(query){
   queries.push(query);
   return {bind(...args){return {
     async first(){return sql.prepare(query).get(...args)??null;},
     async all(){
       const results=sql.prepare(query).all(...args);
       if(query.includes("FROM core_task_journals"))onJournalRead?.(sql);
       return {success:true,results};
     }
   };}};
 }};
 const request=new Request("https://bor.example/api/chat",{method:"POST"});
 const ports=createCoreD1ReadPorts({db,httpRequest:request,
   resolveSession:resolveSession??(async req=>{assert.equal(req,request);return {id:"u1"};}),
   resolveSessionHash:resolveSessionHash??(async(req,owner)=>{assert.equal(req,request);assert.equal(owner,"u1");return sessionHash;})
 });
 return {sql,db,ports,sessionHash,otherHash,queries};
}
test("dispatcher D1 authentication ignores caller identity and exposes no session hash",async t=>{
 const f=fixture(t);
 const p=await f.ports.authenticate({userId:"u2",sessionHash:f.otherHash});
 assert.deepEqual(p,{kind:"user",subjectId:"u1"});
 assert.equal(Object.isFrozen(p),true);
 assert.equal(await f.ports.authorizeWorkspace({principal:p,workspaceId:"w1"}),true);
 assert.equal(await f.ports.authorizeWorkspace({principal:p,workspaceId:"w2"}),false);
 const s=await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"});
 assert.equal(s.version,1);assert.equal(s.revision,0);assert.equal(s.steps[0].action,"chat.reply");
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w2",taskId:"t1"}),null);
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t3"}),null);
});
test("a copied or forged principal cannot authorize or read, even for the correct owner",async t=>{
 const f=fixture(t),p=await f.ports.authenticate(),before=f.queries.length;
 assert.equal(await f.ports.authorizeWorkspace({principal:{...p},workspaceId:"w1"}),false);
 assert.equal(await f.ports.loadTask({principal:{...p},workspaceId:"w1",taskId:"t1"}),null);
 assert.equal(f.queries.length,before);
});
test("missing session, expired token and mismatched owner fail before workspace access",async t=>{
 const absent=fixture(t,{resolveSession:async()=>null});
 assert.equal(await absent.ports.authenticate(),null);
 assert.equal(absent.queries.length,0);
 const mismatch=fixture(t,{resolveSessionHash:async()=>"b".repeat(64)});
 assert.equal(await mismatch.ports.authenticate(),null);
 const expired=fixture(t);expired.sql.exec("UPDATE sessions SET expires_at=unixepoch()");
 assert.equal(await expired.ports.authenticate(),null);
 const malformed=fixture(t,{resolveSessionHash:async()=>"bad"});
 assert.equal(await malformed.ports.authenticate(),null);
});
test("session revocation between authorization and load never discloses a journal",async t=>{
 const f=fixture(t),p=await f.ports.authenticate();
 assert.equal(await f.ports.authorizeWorkspace({principal:p,workspaceId:"w1"}),true);
 f.sql.prepare("DELETE FROM sessions WHERE token_hash=?").run(f.sessionHash);
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"}),null);
 assert.equal(await f.ports.authorizeWorkspace({principal:p,workspaceId:"w1"}),false);
});
test("scope deletion rejects even orphaned journal rows",async t=>{
 const f=fixture(t),p=await f.ports.authenticate();
 f.sql.exec("DELETE FROM core_tasks WHERE id='t1' AND user_id='u1'");
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"}),null);
 f.sql.exec("DELETE FROM core_workspaces WHERE id='w3' AND user_id='u1'");
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w3",taskId:"t3"}),null);
});
test("session revocation after journal SELECT and before return fails closed",async t=>{
 const f=fixture(t,{onJournalRead:sql=>sql.exec("DELETE FROM sessions WHERE user_id='u1'")});
 const p=await f.ports.authenticate();
 assert.equal(await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"}),null);
});
test("authorized reader replays valid events and rejects inconsistent revisions",async t=>{
 const f=fixture(t),p=await f.ports.authenticate();
 const event=JSON.stringify({type:"start",taskId:"t1",expectedRevision:0,stepId:"s1",runId:"r1",admissionRef:"a1"});
 f.sql.prepare("INSERT INTO core_task_events VALUES('u1','w1','t1',1,?)").run(event);
 f.sql.exec("UPDATE core_task_journals SET revision=1 WHERE user_id='u1' AND workspace_id='w1' AND task_id='t1'");
 const state=await f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"});
 assert.equal(state.revision,1);assert.equal(state.steps[0].status,"running");
 f.sql.exec("UPDATE core_task_journals SET revision=2 WHERE user_id='u1' AND workspace_id='w1' AND task_id='t1'");
 await assert.rejects(f.ports.loadTask({principal:p,workspaceId:"w1",taskId:"t1"}),/journal_inconsistent/);
});
test("new authorized query requires a valid session hash; legacy reader stays unchanged",async t=>{
 const f=fixture(t),scope={userId:"u1",workspaceId:"w1",taskId:"t1"};
 assert.throws(()=>prepareAuthorizedTaskJournalRead(f.db,scope),/invalid_journal_session/);
 assert.throws(()=>prepareAuthorizedTaskJournalRead(f.db,scope,"bad"),/invalid_journal_session/);
 assert.equal((await prepareAuthorizedTaskJournalRead(f.db,scope,f.otherHash).all()).results.length,0);
 assert.equal((await prepareTaskJournalRead(f.db,scope).all()).results.length,1);
});
test("read ports compose with the existing dispatcher and block foreign or stale tasks before admission",async t=>{
 const f=fixture(t);let admitted=0;
 const denied=async()=>{throw Error("unexpected_mutation");};
 const dispatcher=createCoreDispatcher({ports:{...f.ports,authorizeStep:async()=>{admitted++;return {allowed:false};},
  verifyApproval:denied,reserveBudget:denied,persistDispatchIntent:denied,claimDispatch:denied,dispatchOnce:denied,
  observeOutcome:denied,settleBudget:denied,finishTask:denied,releaseReservation:denied,markUncertain:denied}});
 const request={requestId:"corr1",operationKey:"server1",workspaceId:"w1",taskId:"t1",stepId:"s1",action:"chat.reply",expectedRevision:0};
 assert.equal((await dispatcher.dispatch({...request,workspaceId:"w2"})).reason,"workspace_forbidden");
 assert.equal((await dispatcher.dispatch({...request,expectedRevision:1})).reason,"task_revision_conflict");
 assert.equal(admitted,0);
 assert.equal((await dispatcher.dispatch(request)).reason,"step_admission_denied");
 assert.equal(admitted,1);
});
