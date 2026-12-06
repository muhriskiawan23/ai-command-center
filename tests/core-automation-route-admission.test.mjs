import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {handleD1AutomationRoute} from '../src/core/automation/core-d1-automation-route.js';
import {enqueueD1AutomationReview} from '../src/core/automation/core-d1-automation-enqueue.js';
const origin='https://fixture.invalid',token='A'.repeat(43),hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 for(const p of ['migrations/0001_auth_and_chat.sql','evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql'])raw.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 const at=raw.prepare('SELECT unixepoch() AS t').get().t,now=()=>at;
 for(const u of ['owner','other']){raw.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)').run(u,u+'@example.invalid',at-100,at-100);raw.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(u+'-w',u,'fixture',at-100);}
 raw.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(token),'owner',at+600,at-100);
 let reads=0,batches=0,limitHook=()=>{};const keys=[];
 const DB={prepare(sql){return {bind(...args){return {sql,args,async first(){reads++;return raw.prepare(sql).get(...args)??null;}};}};},async batch(items){batches++;raw.exec('BEGIN IMMEDIATE');try{const result=items.map(({sql,args})=>{const stmt=raw.prepare(sql);if(/^SELECT/i.test(sql))stmt.all(...args);else stmt.run(...args);return {success:true};});raw.exec('COMMIT');return result;}catch(e){raw.exec('ROLLBACK');throw e;}}};
 const env={DB,BOR_CORE_AUTOMATIONS_ENABLED:'true',CHAT_LIMITER:{async limit({key}){keys.push(key);limitHook();return {success:true};}}};
 const call=(action,input)=>handleD1AutomationRoute(new Request(origin+'/api/core/automations/'+action,{method:'POST',headers:{Origin:origin,Cookie:'__Host-borai_session='+token,'Content-Type':'application/json'},body:JSON.stringify(input)}),env,{now});
 const input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:0,intervalSeconds:60,firstDue:at+120,expiresAt:at+500};
 const scope={userId:'owner',workspaceId:'owner-w',scheduleId:'s1'};
 // Seed a due review, then exercise real enqueue rather than fabricating its journal.
 const due=at-1;
 async function pending(){
  raw.prepare('INSERT INTO core_automation_schedules VALUES(?,?,?,?,?,?,?,0)').run('owner','owner-w','s1',1,'old-ref',60,due);
  raw.prepare('INSERT INTO core_automation_consents VALUES(?,?,?,?,?,?,?,?,?)').run('owner','owner-w','s1',1,'old-ref',60,at-100,due,at+500);
  assert.equal((await enqueueD1AutomationReview(DB,scope,{expectedVersion:1,expectedDue:due,now:at})).replayed,false);
 }
 const snapshot=()=>['core_automation_consent_proposals','core_automation_consent_receipts','core_automation_schedules','core_automation_consents','core_automation_occurrences','core_tasks','core_task_journals','core_task_events'].map(table=>raw.prepare('SELECT * FROM '+table+' ORDER BY 1').all());
 return {raw,call,input,scope,due,pending,snapshot,keys,batches:()=>batches,reads:()=>reads,change:f=>{limitHook=f;},drift:()=>raw.prepare('UPDATE sessions SET expires_at=expires_at+1 WHERE token_hash=?').run(hash(token))};
}
test('stable admitted session can prepare and confirm one zero-cost schedule',async t=>{
 const f=fixture(t),p=await f.call('prepare',f.input);assert.equal(p.status,200);const proposal=(await p.json()).result;assert.equal(proposal.maxCostMicroUsd,0);
 const input={...f.input,consentRef:proposal.consentRef,confirmed:true};assert.equal((await f.call('confirm',input)).status,200);assert.equal((await f.call('confirm',input)).status,409);
 assert.equal(f.raw.prepare('SELECT count(*) AS n FROM core_automation_schedules').get().n,1);assert.ok(f.keys.every(k=>k==='core-automations:owner'));
});
test('stable admitted session acknowledges real queued journal and revokes schedule',async t=>{
 const f=fixture(t);await f.pending();const input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:1};const ack=await f.call('acknowledge',{...input,expectedDue:f.due});assert.equal(ack.status,200);assert.equal((await ack.json()).result.status,'succeeded');
 const revoke=await f.call('revoke',input);assert.equal(revoke.status,200);assert.equal((await revoke.json()).result.revoked,true);assert.equal(f.raw.prepare('SELECT revision FROM core_task_journals').get().revision,2);assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
});
for(const action of ['prepare','confirm','acknowledge','revoke'])test('HTTP '+action+' refuses session expiry drift before any mutation',async t=>{
 const f=fixture(t);let input=f.input;if(action==='confirm'){const proposal=(await (await f.call('prepare',input)).json()).result;input={...input,consentRef:proposal.consentRef,confirmed:true};}if(action==='acknowledge'||action==='revoke'){await f.pending();input={workspaceId:'owner-w',scheduleId:'s1',expectedVersion:1,...(action==='acknowledge'?{expectedDue:f.due}:{})};}
 const before=f.snapshot(),batches=f.batches(),reads=f.reads();f.change(f.drift);const response=await f.call(action,input);assert.equal(response.status,409);assert.deepEqual(f.snapshot(),before);assert.equal(f.batches(),batches);assert.equal(f.reads()-reads,2);assert.equal((await response.json()).result,undefined);
});
test('limiter owner cannot be exchanged for another workspace owner mid-request',async t=>{
 const f=fixture(t),before=f.snapshot();f.change(()=>f.raw.prepare('UPDATE sessions SET user_id=? WHERE token_hash=?').run('other',hash(token)));
 const response=await f.call('prepare',{...f.input,workspaceId:'other-w'});assert.equal(response.status,409);assert.deepEqual(f.keys,['core-automations:owner']);assert.equal(f.batches(),0);assert.deepEqual(f.snapshot(),before);
});
