import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {handleCoreAgentDispatchStatus as handle} from '../src/core/agent-dispatch-status-route.js';
const origin='https://v3-staging.getborai.com',path='/api/core/agents/dispatch-status';
const target={workspaceId:'w',taskId:'t',runId:'r',expectedRevision:2};
const a='a'.repeat(64),b='b'.repeat(64),token='x'.repeat(43);
const tokenHash=createHash('sha256').update(token).digest('hex');
function fixture(t){
 const sqlite=new DatabaseSync(':memory:'); t.after(()=>sqlite.close());
 // Minimal supporting tables; exact claim and pin schemas are loaded below.
 sqlite.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE users(id TEXT PRIMARY KEY);
 CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),created_at INTEGER,expires_at INTEGER);
 CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,revision INTEGER,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_task_budget_reservations(user_id TEXT,workspace_id TEXT,task_id TEXT,operation_key TEXT,provider TEXT,model_id TEXT,PRIMARY KEY(user_id,workspace_id,task_id));
 CREATE TABLE core_agent_budget_bindings(user_id TEXT,workspace_id TEXT,task_id TEXT,operation_key TEXT,proposal_digest TEXT,PRIMARY KEY(user_id,workspace_id,task_id));`);
 for(const f of ['core-agent-external-claims','core-agent-response-pins'])sqlite.exec(readFileSync(new URL('../evaluation/'+f+'.sql',import.meta.url),'utf8'));
 sqlite.exec("INSERT INTO users VALUES ('owner'),('foreign'); INSERT INTO core_task_journals VALUES ('owner','w','t',2),('foreign','w','t',2); INSERT INTO core_task_budget_reservations VALUES ('owner','w','t','op','openai','model');");
 const now=Math.floor(Date.now()/1000);
 sqlite.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run(tokenHash,'owner',now-60,now+600);
 sqlite.prepare('INSERT INTO core_agent_budget_bindings VALUES (?,?,?,?,?)').run('owner','w','t','op',a);
 const claim=sqlite.prepare('INSERT INTO core_agent_external_claims(user_id,workspace_id,task_id,run_id,proposal_digest,adapter_id,receipt_ref,claimed_at) VALUES (?,?,?,?,?,?,?,?)');
 claim.run('owner','w','t','r',a,'adapter','receipt',100);
 claim.run('foreign','w','t','foreign-run',a,'adapter','foreign-receipt',100);
 const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {async first(){return stmt.get(...args)??null;},async all(){return {success:true,results:stmt.all(...args)};}};}};}};
 const env={DB:db,CHAT_LIMITER:{async limit(){return {success:true};}},BOR_CORE_AGENT_STATUS_PILOT_ENABLED:'true',BOR_CORE_AGENT_STATUS_PILOT_OWNER_ID:'owner'};
 const read=(override={})=>handle(new Request(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+token},body:JSON.stringify({...target,...override})}),env);
 const accept=()=>sqlite.prepare('UPDATE core_agent_external_claims SET accepted_at=101,acceptance_digest=? WHERE user_id=? AND run_id=?').run(a,'owner','r');
 const pin=()=>sqlite.prepare('INSERT INTO core_agent_response_pins VALUES (?,?,?,?,?,?,?,?,?,?)').run('owner','w','t','r','project','model','resp_private',b,a,a);
 return {sqlite,read,accept,pin};
}
test('SQLite: real join returns unknown and never permits retry',async t=>{const f=fixture(t);const r=await f.read();assert.equal(r.status,200);assert.deepEqual(await r.json(),{version:1,status:'dispatch_outcome_unknown',revision:2,authorization:'not_granted',retryAllowed:false});});
test('SQLite: acceptance requires a matching pin and never returns identity',async t=>{const f=fixture(t);f.accept();assert.equal((await f.read()).status,404);f.pin();const r=await f.read();assert.deepEqual(await r.json(),{version:1,status:'acceptance_recorded',revision:2,authorization:'not_granted',retryAllowed:false});});
test('SQLite: recorded observation is visible only at the current revision',async t=>{const f=fixture(t);f.accept();f.pin();f.sqlite.prepare('UPDATE core_agent_external_claims SET observation_digest=?,observed_acceptance_digest=? WHERE user_id=? AND run_id=?').run(b,a,'owner','r');assert.equal((await (await f.read()).json()).status,'observation_recorded');f.sqlite.exec("UPDATE core_task_journals SET revision=3 WHERE user_id='owner'");assert.equal((await f.read()).status,404);assert.equal((await (await f.read({expectedRevision:3})).json()).status,'observation_recorded');});
test('SQLite: foreign evidence is not visible and revocation closes route',async t=>{const f=fixture(t);assert.equal((await f.read({runId:'foreign-run'})).status,404);f.sqlite.exec('DELETE FROM sessions');assert.equal((await f.read()).status,404);});
test('SQLite: schema rejects a premature response pin',async t=>{const f=fixture(t);assert.throws(f.pin,/agent_response_pin_mismatch/);assert.equal((await (await f.read()).json()).status,'dispatch_outcome_unknown');});
