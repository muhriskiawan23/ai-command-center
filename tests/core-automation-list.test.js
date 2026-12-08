import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createAutomationSchedule} from '../evaluation/core-automation-schedule.js';
import {maybeHandleAutomationHttp} from '../src/core/automation-runtime.js';
const origin='https://fixture.example.invalid';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('PRAGMA foreign_keys=ON');
 db.exec(readFileSync(new URL('../migrations/0001_auth_and_chat.sql',import.meta.url),'utf8'));
 for(const n of ['core-workspace-schema.sql','core-task-journal.sql','core-automation-schedule.sql','core-automation-consent.sql'])db.exec(readFileSync(new URL('../evaluation/'+n,import.meta.url),'utf8'));
 for(const u of ['owner','other']){db.prepare('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,1,1)').run(u,u+'@example.invalid');db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,1)').run(u+'-workspace',u,u+' workspace');}
 const service=createAutomationSchedule(db);let user='owner',clock=100;const keys=[],reads=[];
 const add=(scheduleId,userId='owner')=>{const s={userId,workspaceId:userId+'-workspace',scheduleId};service.create(s,{consentRef:'receipt:'+scheduleId,intervalSeconds:60,firstDue:90,now:1,expiresAt:1000});return s;};
 const env={BOR_CORE_AUTOMATIONS_ENABLED:'true',DB:{prepare(sql){reads.push(sql);return {bind(...args){return {all:async()=>({success:true,results:db.prepare(sql).all(...args)})}}}}},CHAT_LIMITER:{limit:async x=>{keys.push(x.key);return {success:true}}}};
 const getSession=async()=>user?{id:user}:null;
 const call=(query='',method='GET')=>maybeHandleAutomationHttp(new Request(origin+'/api/core/automations/list'+query,{method}),env,{getSession,now:()=>clock});
 return {db,service,add,env,call,keys,reads,user:x=>{user=x},clock:x=>{clock=x}};
}
test('list is bounded and owner scoped; never returns receipt or raw event',async t=>{const f=fixture(t);const s=f.add('a');f.service.enqueueDue(s,{expectedVersion:1,expectedDue:90,now:100});f.add('foreign','other');const r=await f.call();assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');const p=await r.json();assert.equal(p.schedules.length,1);assert.equal(p.schedules[0].latestReview.status,'pending');assert.equal(p.schedules[0].status,'active');assert.doesNotMatch(JSON.stringify(p),/receipt:|foreign|other-workspace|plan_json/);assert.equal(f.reads.length,2);assert.deepEqual(p.workspaces,[{id:"owner-workspace",title:"owner workspace"}]);assert.deepEqual(f.keys,['core-automations:owner']);f.user('other');assert.equal((await (await f.call()).json()).schedules[0].scheduleId,'foreign');});
test('list distinguishes completed, revoked, expired and corrupted records',async t=>{const f=fixture(t),s=f.add('a');f.service.enqueueDue(s,{expectedVersion:1,expectedDue:90,now:100});f.service.acknowledgeReview(s,{expectedVersion:1,expectedDue:90,now:100});let p=(await (await f.call()).json()).schedules[0];assert.equal(p.latestReview.status,'succeeded');f.clock(1000);p=(await (await f.call()).json()).schedules[0];assert.equal(p.status,'expired');f.service.revoke(s,1);assert.equal((await (await f.call()).json()).schedules[0].status,'revoked');f.db.exec("UPDATE core_task_events SET event_json='{}' WHERE revision=2");p=(await (await f.call()).json()).schedules[0];assert.equal(p.status,'unverified');assert.equal(p.latestReview,null);});
test('missing consent stays visible as unverified, and coverage is explicit',async t=>{const f=fixture(t);for(let i=0;i<10;i++)f.add('s'+i);f.db.exec("DELETE FROM core_automation_consents WHERE schedule_id='s0'");const p=await (await f.call()).json();assert.equal(p.schedules.length,8);assert.equal(p.truncated,true);assert.equal(p.schedules[0].status,'unverified');});
test('list default off, query spoofing, mutation method, anonymous and limiter denial fail closed',async t=>{const f=fixture(t);f.env.BOR_CORE_AUTOMATIONS_ENABLED='false';assert.equal((await f.call()).status,404);f.env.BOR_CORE_AUTOMATIONS_ENABLED='true';assert.equal((await f.call('?owner=other')).status,400);assert.equal((await f.call('','POST')).status,405);f.user(null);assert.equal((await f.call()).status,401);f.user('owner');f.env.CHAT_LIMITER.limit=async()=>({success:false});assert.equal((await f.call()).status,429);assert.deepEqual(f.reads,[]);});
test('list drops result after session change and sanitizes backend failure',async t=>{const f=fixture(t);f.add('a');f.env.CHAT_LIMITER.limit=async()=>{f.user('other');return {success:true}};assert.equal((await f.call()).status,401);assert.deepEqual(f.reads,[]);f.user('owner');f.env.CHAT_LIMITER.limit=async()=>({success:true});f.env.DB.prepare=()=>{throw Error('fixture detail')};const r=await f.call();assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/fixture detail/);});

test('session revoked during limiter stops all schedule and workspace reads',async t=>{
 const f=fixture(t);f.add('a');f.env.CHAT_LIMITER.limit=async()=>{f.user(null);return {success:true};};
 const r=await f.call();assert.equal(r.status,401);assert.deepEqual(f.reads,[]);assert.equal(r.headers.get('cache-control'),'no-store');
});

// The first scoped query may complete after revocation. Do not fetch the
// next workspace projection or return any schedule metadata in that case.
test('revoked or replaced owner during schedule read prevents workspace query',async t=>{
 for(const actor of [null,'other']){
  const f=fixture(t);f.add('a');const prepare=f.env.DB.prepare;
  f.env.DB.prepare=sql=>{const stmt=prepare(sql);return {bind(...args){const bound=stmt.bind(...args);return {all:async()=>{const rows=await bound.all();f.user(actor);return rows;}};}};};
  const r=await f.call();assert.equal(r.status,401);assert.equal(f.reads.length,1);assert.equal(r.headers.get('cache-control'),'no-store');assert.doesNotMatch(await r.text(),/owner-workspace|schedules/);
 }
});
test('revoked or replaced owner during workspace read prevents disclosure',async t=>{
 for(const actor of [null,'other']){
  const f=fixture(t);f.add('a');const prepare=f.env.DB.prepare;
  f.env.DB.prepare=sql=>{const stmt=prepare(sql);return {bind(...args){const bound=stmt.bind(...args);return {all:async()=>{const rows=await bound.all();if(f.reads.length===2)f.user(actor);return rows;}};}};};
  const r=await f.call();assert.equal(r.status,401);assert.equal(f.reads.length,2);assert.doesNotMatch(await r.text(),/owner-workspace|schedules/);
 }
});
