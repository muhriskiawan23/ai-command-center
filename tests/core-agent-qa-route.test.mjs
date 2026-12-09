import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createTaskJournal} from '../evaluation/core-task-journal.js';
import {createAgentApprovalStore} from '../evaluation/core-approval.js';
import {AGENT_QA_ORIGIN,AGENT_QA_PATH,deriveAgentQaProposal,handleCoreAgentQa} from '../evaluation/core-agent-qa-route.js';
import qaWorker from '../evaluation/core-agent-qa-application-worker.mjs';
const owner='agent-qa-owner',scope={userId:owner,workspaceId:'w1',taskId:'t1'},token='a'.repeat(43),otherToken='b'.repeat(43);
const tokenHash=t=>createHash('sha256').update(t).digest('hex');
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
 raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);");
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-approval.sql','core-agent-effect.sql','core-agent-fixture-effect.sql','core-agent-qa-control.sql'])
  raw.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=Math.floor(Date.now()/1000);
 raw.prepare('INSERT INTO users VALUES(?),(?)').run(owner,'agent-qa-other');
 raw.prepare('INSERT INTO sessions VALUES(?,?,?,?),(?,?,?,?)').run(tokenHash(token),owner,at-1,at+600,tokenHash(otherToken),'agent-qa-other',at-1,at+600);
 raw.prepare("INSERT INTO core_agent_qa_control VALUES(1,?,'armed',?)").run(owner,at+600);
 raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run('w1',owner,'Fixture',at);
 raw.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run('t1',owner,'w1','req1',at);
 const journal=createTaskJournal(raw);
 journal.create(scope,{steps:[{id:'fixture',capability:'agent',action:'agent.fixture_write',dependsOn:[]}]});
 journal.append(scope,'wait',{taskId:'t1',expectedRevision:0,type:'wait_for_approval',stepId:'fixture'});
 journal.append(scope,'approved',{taskId:'t1',expectedRevision:1,type:'approval_observed',stepId:'fixture',approvalRef:'approval1'});
 let reads=0,limits=0,production=0,hook=null;
 const stmt=(sql,args=[])=>({sql,args,bind:(...a)=>stmt(sql,a),async first(){reads++;return raw.prepare(sql).get(...args)??null;},async all(){reads++;return {success:true,results:raw.prepare(sql).all(...args)};}});
 const qa={prepare:sql=>stmt(sql),async batch(list){
  reads++;
  if(hook&&list.some(x=>/^(INSERT|UPDATE)/.test(x.sql))){const fn=hook;hook=null;fn();}
  raw.exec('BEGIN IMMEDIATE');
  try{const result=list.map(x=>({success:true,results:raw.prepare(x.sql).all(...x.args)}));raw.exec('COMMIT');return result;}
  catch(e){raw.exec('ROLLBACK');throw e;}
 }};
 const env={BOR_CORE_AGENT_QA_ENABLED:'true',BOR_CORE_AGENT_QA_OWNER_ID:owner,BOR_AGENT_QA_DB:qa,DB:{prepare(){production++;throw Error('production must not be accessed');}},
  CHAT_LIMITER:{async limit(){limits++;return {success:true};}}};
 const request=(operation,expectedRevision=2,options={})=>new Request((options.origin??AGENT_QA_ORIGIN)+AGENT_QA_PATH,{method:options.method??'POST',
  headers:{Origin:options.headerOrigin??AGENT_QA_ORIGIN,'Content-Type':'application/json',Cookie:options.cookie??'__Host-borai_session='+token,...options.headers},
  ...((options.method??'POST')==='POST'?{body:options.body??JSON.stringify({workspaceId:'w1',taskId:'t1',operation,expectedRevision})}:{})});
 const call=(op,revision,options)=>handleCoreAgentQa(request(op,revision,options),env);
 const approve=async()=>createAgentApprovalStore(raw).recordVerifiedApproval(await deriveAgentQaProposal(scope,journal.read(scope)),'approval1',Date.now()-500,Date.now()+120000);
 return {raw,journal,env,qa,request,call,approve,hook:fn=>hook=fn,reads:()=>reads,limits:()=>limits,production:()=>production,
  count:table=>raw.prepare('SELECT count(*) n FROM '+table).get().n};
}
test('QA application route drives preapproved synthetic Agent through durable start, effect, evidence and finish',async t=>{
 const f=fixture(t);await f.approve();
 assert.equal((await f.call('start',2)).status,200);
 const state=await (await f.call('status',3)).json();assert.equal(state.task.status,'running');
 assert.equal((await f.call('finish',3)).status,404);
 assert.equal((await f.call('observe',3)).status,404);
 assert.equal((await f.call('execute',3)).status,200);
 assert.equal((await f.call('execute',3)).status,404);
 assert.equal(f.count('core_agent_fixture_effects'),1);
 assert.equal((await f.call('observe',3)).status,200);
 const response=await f.call('finish',3);assert.equal(response.status,200);
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 const body=await response.json();assert.equal(body.task.status,'succeeded');assert.equal(body.task.revision,4);
 assert.equal(body.authorization,'not_granted');assert.equal(body.retryAllowed,false);
 assert.doesNotMatch(JSON.stringify(body),/approval1|qa-run:|qa-admit:|fixture:|[a-f0-9]{64}/);
 assert.equal((await f.call('finish',3)).status,404);assert.equal(f.production(),0);
});
test('QA route defaults off, rejects real hosts and shared database before reads',async t=>{
 const f=fixture(t);delete f.env.BOR_CORE_AGENT_QA_ENABLED;assert.equal((await f.call('status',2)).status,404);
 f.env.BOR_CORE_AGENT_QA_ENABLED='true';assert.equal((await f.call('status',2,{origin:'https://v3-staging.getborai.com'})).status,404);
 f.env.DB=f.qa;assert.equal((await f.call('status',2)).status,404);assert.equal(f.reads(),0);
});
test('QA route rejects non-owner, cross-site, duplicate cookie, malformed body and raw authority fields',async t=>{
 const f=fixture(t);await f.approve();
 assert.equal((await f.call('start',2,{cookie:'__Host-borai_session='+otherToken})).status,404);
 assert.equal((await f.call('start',2,{headerOrigin:'https://evil.invalid'})).status,404);
 assert.equal((await f.call('start',2,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,404);
 assert.equal((await f.call('start',2,{cookie:'__Host-borai_session='+token+'; __Host-borai_session='+token})).status,404);
 assert.equal((await f.call('start',2,{body:JSON.stringify({workspaceId:'w1',taskId:'t1',expectedRevision:2,operation:'start',proposal:{}})})).status,400);
 assert.equal((await f.call('start',2,{body:'{'})).status,400);
 assert.equal((await f.call('start',2,{body:' '.repeat(1025)})).status,413);
 assert.equal((await f.call('status',2,{method:'GET'})).status,405);
 assert.equal(f.journal.read(scope).revision,2);assert.equal(f.limits(),0);
});
test('QA route does not issue approval and enforces limiter, armed control and exact revision',async t=>{
 const f=fixture(t);
 assert.equal((await f.call('start',2)).status,404);
 assert.equal(f.count('core_action_approvals'),0);await f.approve();
 f.env.CHAT_LIMITER.limit=async()=>({success:false});assert.equal((await f.call('start',2)).status,429);
 f.env.CHAT_LIMITER.limit=async()=>({success:true});
 f.raw.exec("UPDATE core_agent_qa_control SET mode='off'");
 assert.equal((await f.call('start',2)).status,404);
 f.raw.exec("UPDATE core_agent_qa_control SET mode='armed'");
 assert.equal((await f.call('start',3)).status,404);assert.equal(f.journal.read(scope).revision,2);
});
test('QA session or control revocation during mutation rolls back the entire Agent start',async t=>{
 for(const sql of ['DELETE FROM sessions',"UPDATE core_agent_qa_control SET mode='off'"]){
  const f=fixture(t);await f.approve();f.hook(()=>f.raw.exec(sql));
  assert.equal((await f.call('start',2)).status,404);
  assert.equal(f.journal.read(scope).revision,2);
  assert.equal(f.raw.prepare('SELECT consumed_at FROM core_action_approvals').get().consumed_at,null);
 }
});
test('QA cancellation before start prevents execution and after start prevents success',async t=>{
 const f=fixture(t);await f.approve();assert.equal((await f.call('cancel',2)).status,200);
 assert.equal((await f.call('start',3)).status,404);assert.equal(f.count('core_agent_fixture_effects'),0);
 const g=fixture(t);await g.approve();await g.call('start',2);await g.call('execute',3);await g.call('observe',3);
 assert.equal((await g.call('cancel',3)).status,200);assert.equal((await g.call('finish',4)).status,404);
 assert.equal(g.journal.read(scope).status,'stopping');
});
test('QA finalization rejects deletion of canonical fixture effect after evidence is recorded',async t=>{
 const f=fixture(t);await f.approve();await f.call('start',2);await f.call('execute',3);await f.call('observe',3);
 f.raw.exec('DELETE FROM core_agent_fixture_effects');
 assert.equal((await f.call('finish',3)).status,404);assert.equal(f.journal.read(scope).revision,3);
});

test('isolated application Worker exposes QA route only through its dedicated entrypoint',async t=>{
 const f=fixture(t);await f.approve();
 assert.equal((await qaWorker.fetch(f.request('start',2),f.env)).status,200);
 assert.equal((await qaWorker.fetch(f.request('execute',3),f.env)).status,200);
 assert.equal((await qaWorker.fetch(f.request('observe',3),f.env)).status,200);
 const response=await qaWorker.fetch(f.request('finish',3),f.env);
 assert.equal(response.status,200);assert.equal((await response.json()).task.status,'succeeded');
 assert.equal(f.production(),0);
});
