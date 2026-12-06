import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {handleHostedSchedulerQa} from '../src/core/hosted-scheduler-qa.js';
const origin='https://v3-staging.getborai.com',path='/api/core/automations/qa-scheduler',token='A'.repeat(43),other='B'.repeat(43),sha=x=>createHash('sha256').update(x).digest('hex');
const workspace='synthetic-v14-journal',schedule='synthetic-scheduler-qa';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 db.exec(readFileSync(new URL('../migrations/0001_auth_and_chat.sql',import.meta.url),'utf8'));
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-task-outbox.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+name,import.meta.url),'utf8'));
 const at=db.prepare('SELECT unixepoch() AS t').get().t,due=at-1;
 for(const [u,v] of [['owner',token],['foreign',other]]){
  db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(u,u+'@example.invalid',at-100,at-100);
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha(v),u,at-100,at+900);
 }
 db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').run(workspace,'owner','[SYNTHETIC QA] Journal',at-100);
 const seed=(id,ref)=>{
  db.prepare('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,60,?)').run('owner',workspace,id,ref,due);
  db.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,1,?,60,?,?,?)').run('owner',workspace,id,ref,at-100,due,at+600);
  db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,?)').run(ref,'owner',workspace,'a'.repeat(64),at-100,at-40,at-90);
  db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,?)').run(ref,'owner',workspace,'a'.repeat(64),at-90,at-40,at-90);
 };
 seed(schedule,'consent:synthetic');
 let calls=0;const api={beforeBatch:null,prepare(sql){return {bind(...args){return {sql,args,first:async()=>{calls++;return db.prepare(sql).get(...args)??null;},all:async()=>{calls++;return {success:true,results:db.prepare(sql).all(...args)};}};}};},async batch(items){calls+=items.length;api.beforeBatch?.();db.exec('BEGIN IMMEDIATE');try{const result=items.map(({sql,args})=>{const stmt=db.prepare(sql);if(/^SELECT/i.test(sql))stmt.all(...args);else stmt.run(...args);return {success:true};});db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:api,BOR_CORE_AUTOMATIONS_ENABLED:'true',BOR_CORE_AUTOMATION_TICK_ENABLED:'false',BOR_CORE_AUTOMATION_RETENTION_ENABLED:'false',BOR_CORE_RECOVERY_PILOT_ENABLED:'false',BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'false',BOR_GITHUB_CHAT_TOOLS_ENABLED:'false',BOR_WEB_SEARCH_MODE:'off',BOR_WEB_SEARCH_KILL_SWITCH:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'0',BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0',BOR_PLUGIN_TOOL_DAILY_USD_LIMIT:'0',BOR_WEB_SEARCH_DAILY_MICRO_USD:'0',CHAT_LIMITER:{limit:async()=>({success:true})}};
 const request=(opts={})=>new Request(opts.url??origin+path,{method:opts.method??'POST',headers:{Origin:origin,'X-BOR-QA':'scheduler-v1',Cookie:'__Host-borai_session='+token,...opts.headers}});
 const state=()=>({generation:db.prepare('SELECT generation FROM core_automation_tick_state').get().generation,occurrences:db.prepare('SELECT count(*) n FROM core_automation_occurrences').get().n,tasks:db.prepare('SELECT count(*) n FROM core_tasks').get().n,events:db.prepare('SELECT count(*) n FROM core_task_events').get().n});
 return {db,api,env,seed,request,state,calls:()=>calls,call:opts=>handleHostedSchedulerQa(request(opts),env)};
}
test('manual scheduler rejects production origin, unsafe flag, GET and invalid session before writes',async t=>{
 const f=fixture(t);assert.equal((await f.call({url:'https://app.getborai.com'+path})).status,404);
 f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='true';assert.equal((await f.call()).status,404);f.env.BOR_CORE_AUTOMATION_TICK_ENABLED='false';
 assert.equal((await f.call({method:'GET'})).status,405);
 assert.equal((await f.call({headers:{Origin:'https://foreign.invalid'}})).status,400);
 assert.equal((await f.call({headers:{Cookie:''}})).status,401);
 assert.equal((await f.call({headers:{Cookie:'__Host-borai_session='+other}})).status,409);
 assert.deepEqual(f.state(),{generation:0,occurrences:0,tasks:0,events:0});
});
test('exact consented synthetic schedule invokes real checkpoint at most twice with no duplicate and D1 cap',async t=>{
 const f=fixture(t);let count=f.calls();const a=await f.call();assert.equal(a.status,200);const x=await a.json();
 assert.equal(x.generation,1);assert.equal(x.consentVersion,1);assert.equal(x.result.created,1);assert.equal(x.result.unconfirmed,0);assert.equal(x.d1Statements,f.calls()-count);assert.ok(x.d1Statements<=40);
 count=f.calls();const b=await f.call();assert.equal(b.status,200);const y=await b.json();assert.equal(y.generation,2);assert.equal(y.consentVersion,1);assert.equal(y.result.created,0);assert.equal(y.d1Statements,f.calls()-count);assert.ok(y.d1Statements<=40);
 const denied=await f.call();assert.equal(denied.status,409);const proof=await denied.json();assert.equal(proof.code,'qa_generation_limit');assert.equal(proof.generation,2);assert.equal(proof.consentVersion,1);assert.ok(proof.d1Statements<=40);assert.deepEqual(f.state(),{generation:2,occurrences:1,tasks:1,events:0});assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('foreign or additional active schedule, changed consent, and concurrent scope change fail closed',async t=>{
 for(const mode of ['extra','digest','race']){
  const f=fixture(t);
  if(mode==='extra')f.seed('other-active','consent:other');
  if(mode==='digest')f.db.exec("UPDATE core_automation_consent_receipts SET intent_digest='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'");
  if(mode==='race')f.api.beforeBatch=()=>{f.api.beforeBatch=null;f.seed('other-active','consent:other');};
  const r=await f.call();assert.equal(r.status,mode==='race'?503:409);
  assert.deepEqual(f.state(),{generation:0,occurrences:0,tasks:0,events:0});
 }
});

test('renewed v2 retains prior consent and runs at most two generations',async t=>{
 const f=fixture(t);
 const old=f.db.prepare('SELECT * FROM core_automation_consents').get();
 const ref='consent:renewed';
 f.db.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,2,?,60,?,?,?)').run(old.user_id,old.workspace_id,old.schedule_id,ref,old.issued_at,old.first_due,old.expires_at);
 f.db.prepare('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,?)').run(ref,old.user_id,old.workspace_id,'b'.repeat(64),old.issued_at,old.issued_at+60,old.issued_at+10);
 f.db.prepare('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,?)').run(ref,old.user_id,old.workspace_id,'b'.repeat(64),old.issued_at+10,old.issued_at+60,old.issued_at+10);
 f.db.prepare('UPDATE core_automation_schedules SET consent_version=2,consent_ref=?').run(ref);
 for(const generation of [1,2]){
  const before=f.calls(),r=await f.call();assert.equal(r.status,200);const j=await r.json();
  assert.equal(j.generation,generation);assert.equal(j.consentVersion,2);assert.equal(j.result.created,generation===1?1:0);assert.equal(j.d1Statements,f.calls()-before);assert.ok(j.d1Statements<=40);
 }
 assert.equal((await f.call()).status,409);
 assert.deepEqual(f.db.prepare('SELECT consent_version FROM core_automation_consents ORDER BY consent_version').all().map(x=>x.consent_version),[1,2]);
 assert.deepEqual(f.state(),{generation:2,occurrences:1,tasks:1,events:0});
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('manual pilot refuses inconsistent generation, initial due or lease',async t=>{
 for(const sql of [
  'UPDATE core_automation_tick_state SET generation=1',
  'UPDATE core_automation_schedules SET next_due=next_due+60',
  "UPDATE core_automation_tick_state SET lease_id='tick:other',lease_until=unixepoch()+90"
 ]){
  const f=fixture(t);f.db.exec(sql);const old=f.state();assert.equal((await f.call()).status,409);assert.deepEqual(f.state(),old);
 }
});

test('expired v1 to v2 through authenticated routes, checkpoint and review journal',async t=>{
 const f=fixture(t),now=()=>Math.floor(Date.now()/1000);
 const {handleD1AutomationRoute}=await import('../src/core/automation/core-d1-automation-route.js');
 const {readD1AutomationList}=await import('../src/core/automation/core-d1-automation-list.js');
 const read=async()=> (await readD1AutomationList(f.api,'owner',now())).schedules[0];
 const post=async(action,body,session=token)=>{
  const r=await handleD1AutomationRoute(new Request(origin+'/api/core/automations/'+action,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+session},body:JSON.stringify(body)}),f.env);
  return {status:r.status,data:await r.json()};
 };
 const scope={workspaceId:workspace,scheduleId:schedule},v1={...scope,expectedVersion:1};
 f.db.exec('UPDATE core_automation_consents SET first_due=issued_at+1,expires_at=issued_at+2; UPDATE core_automation_schedules SET next_due=(SELECT first_due FROM core_automation_consents WHERE consent_version=1)');
 assert.equal((await read()).status,'expired');
 const prior=f.db.prepare('SELECT * FROM core_automation_consents WHERE consent_version=1').get();
 assert.equal((await post('revoke',v1,other)).status,409);
 const revoked=await post('revoke',v1);assert.equal(revoked.status,200);assert.deepEqual(revoked.data.result,{revoked:true,task:null});
 assert.equal((await read()).status,'revoked');
 const at=now(),intent={...v1,intervalSeconds:60,firstDue:at+3,expiresAt:at+600};
 const prepared=await post('prepare',intent);assert.equal(prepared.status,200);assert.equal(prepared.data.result.maxCostMicroUsd,0);
 const confirm={...intent,consentRef:prepared.data.result.consentRef,confirmed:true};
 assert.equal((await post('confirm',{...confirm,intervalSeconds:120})).status,409);
 assert.equal((await post('confirm',confirm,other)).status,409);
 const renewed=await post('confirm',confirm);assert.equal(renewed.status,200);assert.equal(renewed.data.result.consentVersion,2);
 assert.equal((await post('confirm',confirm)).status,409);
 assert.deepEqual(f.db.prepare('SELECT * FROM core_automation_consents WHERE consent_version=1').get(),prior);
 assert.equal((await read()).consentVersion,2);
 assert.equal((await f.call()).status,409);
 await new Promise(resolve=>setTimeout(resolve,Math.max(0,intent.firstDue*1000-Date.now()+30)));
 const first=await f.call();assert.equal(first.status,200);const a=await first.json();assert.equal(a.generation,1);assert.equal(a.consentVersion,2);assert.equal(a.result.created,1);assert.ok(a.d1Statements<=40);
 const second=await f.call();assert.equal(second.status,200);const b=await second.json();assert.equal(b.generation,2);assert.equal(b.result.created,0);assert.ok(b.d1Statements<=40);
 assert.equal((await f.call()).status,409);
 const pending=await read();assert.equal(pending.latestReview.status,'pending');assert.equal(pending.latestReview.dueAt,intent.firstDue);
 const ack={...scope,expectedVersion:2,expectedDue:intent.firstDue};
 assert.equal((await post('acknowledge',ack,other)).status,409);
 const acknowledged=await post('acknowledge',ack);assert.equal(acknowledged.status,200);assert.equal(acknowledged.data.result.status,'succeeded');
 assert.equal((await post('revoke',{...scope,expectedVersion:2})).status,200);
 const final=await read();assert.equal(final.status,'revoked');assert.equal(final.latestReview.status,'succeeded');assert.equal(final.latestReview.taskId,pending.latestReview.taskId);
 assert.deepEqual(f.state(),{generation:2,occurrences:1,tasks:1,events:2});
 assert.equal(f.db.prepare('SELECT count(*) n FROM core_task_outbox').get().n,2);
 assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
 t.diagnostic('D1-shaped statements: first='+a.d1Statements+', second='+b.d1Statements);
});

test('unrelated conflict cannot masquerade as exhausted pilot',async t=>{
 const f=fixture(t);f.db.exec('UPDATE core_automation_tick_state SET generation=2');
 const r=await f.call();assert.equal(r.status,409);assert.notEqual((await r.json()).code,'qa_generation_limit');
 assert.deepEqual(f.state(),{generation:2,occurrences:0,tasks:0,events:0});
});
