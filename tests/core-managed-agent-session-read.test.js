import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {managedSessionAcceptanceDigest,createManagedSessionReadGuard} from '../evaluation/core-managed-agent-session-read.js';
import {recordSyntheticManagedRoot} from '../evaluation/core-managed-agent-root-turn.js';
import {createManagedAgentTransport} from '../src/core/openai-managed-agent.js';
const operationKey='a'.repeat(64),requestDigest='b'.repeat(64),proposalDigest='c'.repeat(64),token='d'.repeat(64),sessionId='sess_fixture';
const scope={workspaceId:'w1',taskId:'t1',runId:'r1'},auth={session:{id:'u1'},sessionHash:token};
async function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("PRAGMA foreign_keys=ON;CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);CREATE TABLE core_task_journals(user_id TEXT,workspace_id TEXT,task_id TEXT,PRIMARY KEY(user_id,workspace_id,task_id));INSERT INTO core_task_journals VALUES('u1','w1','t1'),('u2','w1','t1');");
 for(const path of ['core-agent-external-claims.sql','core-managed-agent-session-bindings.sql','core-managed-agent-root-turns.sql'])db.exec(readFileSync(new URL('../evaluation/'+path,import.meta.url),'utf8'));
 const digest=await managedSessionAcceptanceDigest({proposalDigest,operationKey,requestDigest,sessionId});
 db.prepare("INSERT INTO sessions VALUES(?,'u1',200)").run(token);
 db.prepare("INSERT INTO core_agent_external_claims(user_id,workspace_id,task_id,run_id,proposal_digest,adapter_id,receipt_ref,claimed_at,acceptance_digest,accepted_at) VALUES('u1','w1','t1','r1',?,'openai-managed-session-v1','receipt',1,?,2)").run(proposalDigest,digest);
 db.prepare("INSERT INTO core_managed_agent_session_bindings VALUES('u1','w1','t1','r1',?,?,?,?)").run(operationKey,requestDigest,sessionId,digest);
 let reads=0;
 const d1={prepare:sql=>({bind:(...args)=>({async all(){reads++;return {success:true,results:db.prepare(sql).all(...args)}}})})};
 const guard=(a=auth,s=scope,clock=()=>100)=>createManagedSessionReadGuard(d1,{auth:a,scope:s,now:clock});
 return {db,guard,digest,reads:()=>reads};
}
test('only exact active owner and accepted task binding authorizes session reads',async t=>{
 const f=await fixture(t),query={sessionId,operationKey};
 assert.equal(await f.guard()(query),true);
 for(const [a,s] of [[{...auth,session:{id:'u2'}},scope],[auth,{...scope,workspaceId:'other'}],[auth,{...scope,taskId:'other'}],[auth,{...scope,runId:'other'}],[{...auth,sessionHash:'e'.repeat(64)},scope]])assert.equal(await f.guard(a,s)(query),false);
 assert.equal(await f.guard()( {...query,sessionId:'sess_other'}),false);
 assert.equal(await f.guard()( {...query,operationKey:'e'.repeat(64)}),false);
 assert.equal(await f.guard()( {...query,turnId:'turn_unpinned'}),false);
 assert.equal(await f.guard(auth,scope,()=>200)(query),false);
 f.db.exec('DELETE FROM sessions');assert.equal(await f.guard()(query),false);
});
test('session binding rejects unknown claims, changes, duplicate provider IDs and corrupt acceptance',async t=>{
 const f=await fixture(t);
 assert.throws(()=>f.db.prepare("UPDATE core_managed_agent_session_bindings SET request_digest=?").run('f'.repeat(64)),/immutable/);
 assert.throws(()=>f.db.prepare("INSERT INTO core_managed_agent_session_bindings VALUES('u2','w1','t1','r1',?,?,?,?)").run('f'.repeat(64),requestDigest,'sess_other',f.digest),/not_accepted/);
 f.db.prepare("INSERT INTO core_agent_external_claims(user_id,workspace_id,task_id,run_id,proposal_digest,adapter_id,receipt_ref,claimed_at,acceptance_digest,accepted_at) VALUES('u2','w1','t1','r1',?,'openai-managed-session-v1','receipt2',1,?,2)").run(proposalDigest,f.digest);
 assert.throws(()=>f.db.prepare("INSERT INTO core_managed_agent_session_bindings VALUES('u2','w1','t1','r1',?,?,?,?)").run('f'.repeat(64),requestDigest,sessionId,f.digest),/UNIQUE/);
 f.db.prepare("UPDATE core_agent_external_claims SET acceptance_digest=? WHERE user_id='u1'").run('f'.repeat(64));
 assert.equal(await f.guard()({sessionId,operationKey}),false);
});
test('transport reads only authorized owned session; never dispatches and never settles',async t=>{
 const f=await fixture(t);let calls=0;
 const env={BOR_OPENAI_AGENTS_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'fixture',BOR_OPENAI_AGENTS_MODEL:'fixture-model',BOR_OPENAI_AGENTS_MAX_CENTS:'3'};
 const fetchImpl=async(url,init)=>{calls++;assert.equal(init.method,'GET');return Response.json({object:'agent.session',id:sessionId,status:'idle',metadata:{bor_operation:operationKey},spend_control:{limit:3,consumed:1}})};
 const guard=f.guard(),transport=createManagedAgentTransport(env,{fetchImpl,authorizeRead:guard});
 await assert.rejects(transport.inspect({sessionId:'sess_other',operationKey}),/denied/);
 await assert.rejects(transport.inspectTurn({sessionId,operationKey,turnId:'turn_unpinned'}),/denied/);
 await assert.rejects(transport.start({kind:'agent',input:'fixture',operationKey,limitCents:1}),/denied/);
 assert.equal(calls,0);assert.equal((await transport.inspect({sessionId,operationKey})).status,'idle');assert.equal(calls,1);
 f.db.exec("DELETE FROM core_task_journals WHERE user_id='u1'");
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_session_bindings').get().n,0);
 assert.equal(await guard({sessionId,operationKey}),false);
});

test('root discovery pins exactly one turn and authorizes only its owner-scoped read',async t=>{
 const f=await fixture(t),query={sessionId,operationKey,turnId:'turn_root'};
 const a={scope:{...scope,userId:'u1'},operationKey,discovery:{sessionId,turnId:'turn_root',status:'queued'},nowMs:3000};
 assert.equal(await f.guard()(query),false);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,scope:{...a.scope,userId:'u2'}}),false);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,nowMs:1}),false);
 assert.equal(await recordSyntheticManagedRoot(f.db,a),true);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,discovery:{...a.discovery,status:'completed'}}),true);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,discovery:{...a.discovery,turnId:'turn_other'}}),false);
 assert.equal(await f.guard()(query),true);
 assert.equal(await f.guard()({...query,turnId:'turn_other'}),false);
 assert.equal(await f.guard({...auth,session:{id:'u2'}})(query),false);
 assert.throws(()=>f.db.exec("UPDATE core_managed_agent_root_turns SET turn_id='turn_other'"),/immutable/);
 f.db.exec("DELETE FROM core_task_journals WHERE user_id='u1'");
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_root_turns').get().n,0);
 assert.equal(await f.guard()(query),false);
});
test('root discovery and exact turn inspection use GET only, never imply settlement',async t=>{
 const f=await fixture(t);let calls=0;
 const env={BOR_OPENAI_AGENTS_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'fixture',BOR_OPENAI_AGENTS_MODEL:'fixture-model',BOR_OPENAI_AGENTS_MAX_CENTS:'3'};
 const root={object:'agent.session.turn',id:'turn_root',session_id:sessionId,subagent_id:null,status:'completed'};
 const transport=createManagedAgentTransport(env,{authorizeRead:f.guard(),fetchImpl:async(url,init)=>{
  calls++;assert.equal(init.method,'GET');
  if(url.endsWith('/'+sessionId))return Response.json({object:'agent.session',id:sessionId,status:'idle',metadata:{bor_operation:operationKey},spend_control:{limit:3,consumed:1}});
  if(url.endsWith('/turns?limit=100'))return Response.json({object:'list',data:[root],has_more:false});
  assert.ok(url.endsWith('/turns/turn_root'));return Response.json(root);
 }});
 const q={sessionId,operationKey,turnId:'turn_root'};
 await assert.rejects(transport.inspectTurn(q),/denied/);assert.equal(calls,0);
 const discovery=await transport.discoverInitialTurn({sessionId,operationKey});
 assert.equal(await recordSyntheticManagedRoot(f.db,{scope:{...scope,userId:'u1'},operationKey,discovery,nowMs:3000}),true);
 assert.deepEqual(await transport.inspectTurn(q),{sessionId,turnId:'turn_root',status:'completed'});
 assert.equal(calls,4);
});

test('read guard denies malformed input and clock faults before querying D1',async t=>{
 const f=await fixture(t),q={sessionId,operationKey},before=f.reads();
 for(const input of [null,undefined,[],false,42,'x',{}])assert.equal(await f.guard()(input),false);
 for(const clock of [()=>{throw Error('clock')},()=>NaN,()=>-1,()=>100.1])assert.equal(await f.guard(auth,scope,clock)(q),false);
 assert.equal(f.reads(),before);
});
test('read guard denies malformed, ambiguous or failed D1 receipts',async()=>{
 const q={sessionId,operationKey},acceptance_digest=await managedSessionAcceptanceDigest({proposalDigest,operationKey,requestDigest,sessionId});
 const row={proposal_digest:proposalDigest,request_digest:requestDigest,acceptance_digest};
 const guard=r=>createManagedSessionReadGuard({prepare:()=>({bind:()=>({all:async()=>r})})},{auth,scope,now:()=>100});
 assert.equal(await guard({success:true,results:[row]})(q),true);
 for(const r of [null,{success:false,results:[row]},{success:true,results:{0:row,length:1}},{success:true,results:[]},{success:true,results:[row,row]},{success:true,results:[null]}])assert.equal(await guard(r)(q),false);
 assert.equal(await createManagedSessionReadGuard({prepare(){throw Error('DB')}},{auth,scope,now:()=>100})(q),false);
});

test('root bookkeeping fails closed on malformed input and preserves caller transaction',async t=>{
 const f=await fixture(t),a={scope:{...scope,userId:'u1'},operationKey,discovery:{sessionId,turnId:'turn_root',status:'queued'},nowMs:3000};
 for(const input of [null,undefined,[],false,42,'x',{}])assert.equal(await recordSyntheticManagedRoot(f.db,input),false);
 f.db.exec('BEGIN IMMEDIATE');
 try{
  f.db.exec('UPDATE sessions SET expires_at=300');
  assert.equal(await recordSyntheticManagedRoot(f.db,a),false);
  assert.equal(f.db.prepare('SELECT expires_at FROM sessions').get().expires_at,300);
  assert.equal(f.db.prepare('SELECT count(*) n FROM core_managed_agent_root_turns').get().n,0);
 }finally{f.db.exec('ROLLBACK');}
 assert.equal(f.db.prepare('SELECT expires_at FROM sessions').get().expires_at,200);
 assert.equal(await recordSyntheticManagedRoot(f.db,a),true);
});
test('root evidence replay cannot predate its immutable observation',async t=>{
 const f=await fixture(t),a={scope:{...scope,userId:'u1'},operationKey,discovery:{sessionId,turnId:'turn_root',status:'queued'},nowMs:3000};
 assert.equal(await recordSyntheticManagedRoot(f.db,a),true);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,nowMs:2999}),false);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,nowMs:3000}),true);
 assert.equal(await recordSyntheticManagedRoot(f.db,{...a,nowMs:4000,discovery:{...a.discovery,status:'completed'}}),true);
 assert.equal(f.db.prepare('SELECT observed_at FROM core_managed_agent_root_turns').get().observed_at,3000);
});
